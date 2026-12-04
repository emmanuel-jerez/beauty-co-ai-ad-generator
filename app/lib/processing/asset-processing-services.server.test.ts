import { DatabaseError } from "@neondatabase/serverless";
import { DrizzleQueryError } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { describe, expect, it, vi } from "vitest";

import { BlobGatewayError } from "~/lib/storage/blob-errors.server";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  derivativePathnameSchema,
  quarantinePathnameSchema,
} from "~/schemas/storage";

import {
  AssetProcessingBlobService,
  AssetProcessingDaoService,
  assetProcessingBlobLayer,
  assetProcessingDaoLayer,
  type AssetProcessingBlobService as AssetProcessingBlobServiceType,
  type AssetProcessingDaoService as AssetProcessingDaoServiceType,
} from "./asset-processing-services.server";
import {
  AssetProcessingClaimError,
  AssetProcessingPersistenceError,
  AssetProcessingProviderError,
} from "./processing-errors.server";
import type {
  AssetProcessingDao,
  ClaimAssetForProcessingResult,
} from "./processing.types";

const ASSET_ID = "77777777-7777-4777-8777-777777777777";

function databaseFailure(message: string, code: string): DrizzleQueryError {
  const error = new DatabaseError(message, 0, "error");
  error.code = code;
  return new DrizzleQueryError("private query", [], error);
}

function dao(): AssetProcessingDao {
  return {
    claimForProcessing: vi.fn((): Promise<ClaimAssetForProcessingResult> =>
      Promise.resolve({ status: "not-found" }),
    ),
    recordProcessed: vi.fn(() => Promise.resolve({ recorded: true as const })),
    recordRejected: vi.fn(() => Promise.resolve({ recorded: true as const })),
  };
}

function blobGateway(): BlobGateway {
  return {
    issueUploadToken: vi.fn(),
    createReadGrant: vi.fn(),
    head: vi.fn(),
    headIfExists: vi.fn(),
    delete: vi.fn(),
    readBytes: vi.fn(() => Promise.resolve(new Uint8Array([1]))),
    writeBytes: vi.fn(() => Promise.resolve()),
  };
}

function runDao<A, E>(
  layerDao: AssetProcessingDao,
  use: (service: AssetProcessingDaoServiceType) => Effect.Effect<A, E>,
): Promise<Exit.Exit<A, E>> {
  return Effect.runPromiseExit(
    Effect.gen(function* () {
      const service = yield* AssetProcessingDaoService;
      return yield* use(service);
    }).pipe(Effect.provide(assetProcessingDaoLayer(layerDao))),
  );
}

function runBlob<A, E>(
  gateway: BlobGateway,
  use: (service: AssetProcessingBlobServiceType) => Effect.Effect<A, E>,
): Promise<Exit.Exit<A, E>> {
  return Effect.runPromiseExit(
    Effect.gen(function* () {
      const service = yield* AssetProcessingBlobService;
      return yield* use(service);
    }).pipe(Effect.provide(assetProcessingBlobLayer(gateway))),
  );
}

function expectedFailure<A, E>(exit: Exit.Exit<A, E>): E {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) throw new Error("expected a failure");
  const failure = Cause.failureOption(exit.cause);
  expect(failure._tag).toBe("Some");
  if (failure._tag !== "Some") throw new Error("expected an expected failure");
  return failure.value;
}

describe("the database service behind processing", () => {
  it("passes an already-typed claim failure through unchanged", async () => {
    const typed = new AssetProcessingClaimError({
      classification: "invariant",
      operation: "unexpected-state",
      assetId: ASSET_ID,
      message: "The DAO already decided what this was.",
    });
    const layerDao = dao();
    vi.mocked(layerDao.claimForProcessing).mockRejectedValue(typed);

    const exit = await runDao(layerDao, (service) =>
      service.claimForProcessing({ assetId: ASSET_ID }),
    );

    expect(Cause.originalError(expectedFailure(exit))).toBe(typed);
  });

  it("turns a recognized database failure into a typed transient one, without its message", async () => {
    const layerDao = dao();
    vi.mocked(layerDao.claimForProcessing).mockRejectedValue(
      databaseFailure("DATABASE_URL=must-not-escape", "08006"),
    );

    const exit = await runDao(layerDao, (service) =>
      service.claimForProcessing({ assetId: ASSET_ID }),
    );

    const error = expectedFailure(exit);
    expect(error.classification).toBe("transient");
    expect(error.operation).toBe("claim");
    expect(error.message).not.toContain("must-not-escape");
  });

  it("classifies a constraint violation as an invariant breach rather than retry state", async () => {
    const layerDao = dao();
    vi.mocked(layerDao.recordProcessed).mockRejectedValue(
      databaseFailure("asset_derivatives_pathname_check", "23514"),
    );

    const exit = await runDao(layerDao, (service) =>
      service.recordProcessed({
        assetId: ASSET_ID,
        checksumSha256: sha256ChecksumSchema.parse("a".repeat(64)),
        pixelWidth: 1,
        pixelHeight: 1,
        sizeInBytes: 1,
        derivatives: [],
      }),
    );

    const error = expectedFailure(exit);
    expect(error.classification).toBe("invariant");
    expect(error.operation).toBe("record-ready");
  });

  it("names the rejection write when that is what failed", async () => {
    const layerDao = dao();
    vi.mocked(layerDao.recordRejected).mockRejectedValue(
      databaseFailure("connection lost", "08006"),
    );

    const exit = await runDao(layerDao, (service) =>
      service.recordRejected({
        assetId: ASSET_ID,
        reason: "a fixed sentence",
        reasonKey: "decode",
      }),
    );

    expect(expectedFailure(exit).operation).toBe("record-rejected");
  });

  it("passes an already-typed persistence failure through unchanged", async () => {
    const typed = new AssetProcessingPersistenceError({
      classification: "terminal",
      operation: "record-ready",
      assetId: ASSET_ID,
      message: "Already decided.",
    });
    const layerDao = dao();
    vi.mocked(layerDao.recordRejected).mockRejectedValue(typed);

    const exit = await runDao(layerDao, (service) =>
      service.recordRejected({
        assetId: ASSET_ID,
        reason: "a fixed sentence",
        reasonKey: "decode",
      }),
    );

    expect(Cause.originalError(expectedFailure(exit))).toBe(typed);
  });

  it("keeps an unrecognized rejection in the defect channel", async () => {
    const layerDao = dao();
    const defect = new Error("a mistake in the DAO");
    vi.mocked(layerDao.claimForProcessing).mockRejectedValue(defect);

    const exit = await runDao(layerDao, (service) =>
      service.claimForProcessing({ assetId: ASSET_ID }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
  });
});

describe("the storage service behind processing", () => {
  it("maps a recognized store failure onto the operation that was attempted", async () => {
    const gateway = blobGateway();
    vi.mocked(gateway.readBytes).mockRejectedValue(
      new BlobGatewayError({
        classification: "transient",
        operation: "read",
        message: "Private Blob storage could not be read.",
      }),
    );

    const exit: Exit.Exit<Uint8Array, AssetProcessingProviderError> =
      await runBlob(gateway, (service) =>
        service.readOriginal({
          assetId: ASSET_ID,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${ASSET_ID}/original.png`,
          ),
          maximumBytes: 1024,
        }),
      );

    const error = expectedFailure(exit);
    expect(error.operation).toBe("read-original");
    expect(error.classification).toBe("transient");
    expect(error.message).toBe("The quarantined original could not be read.");
  });

  it("keeps the store's classification when writing a derivative", async () => {
    const gateway = blobGateway();
    vi.mocked(gateway.writeBytes).mockRejectedValue(
      new BlobGatewayError({
        classification: "terminal",
        operation: "write",
        message:
          "Private Blob storage could not complete a processing operation.",
      }),
    );

    const exit: Exit.Exit<void, AssetProcessingProviderError> = await runBlob(
      gateway,
      (service) =>
        service.writeDerivative({
          assetId: ASSET_ID,
          pathname: derivativePathnameSchema.parse(
            `previews/${ASSET_ID}/preview.webp`,
          ),
          contentType: "image/webp",
          bytes: new Uint8Array([1]),
        }),
    );

    const error = expectedFailure(exit);
    expect(error.operation).toBe("write-derivative");
    expect(error.classification).toBe("terminal");
  });

  it("passes an already-typed provider failure through unchanged", async () => {
    const typed = new AssetProcessingProviderError({
      classification: "terminal",
      operation: "read-original",
      assetId: ASSET_ID,
      message: "Already decided.",
    });
    const gateway = blobGateway();
    vi.mocked(gateway.readBytes).mockRejectedValue(typed);

    const exit = await runBlob(gateway, (service) =>
      service.readOriginal({
        assetId: ASSET_ID,
        pathname: quarantinePathnameSchema.parse(
          `quarantine/${ASSET_ID}/original.png`,
        ),
        maximumBytes: 1024,
      }),
    );

    expect(Cause.originalError(expectedFailure(exit))).toBe(typed);
  });

  it("keeps an unrecognized store rejection in the defect channel", async () => {
    const gateway = blobGateway();
    vi.mocked(gateway.writeBytes).mockRejectedValue(
      new Error("something the SDK does not export"),
    );

    const exit = await runBlob(gateway, (service) =>
      service.writeDerivative({
        assetId: ASSET_ID,
        pathname: derivativePathnameSchema.parse(
          `previews/${ASSET_ID}/preview.webp`,
        ),
        contentType: "image/webp",
        bytes: new Uint8Array([1]),
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
  });
});
