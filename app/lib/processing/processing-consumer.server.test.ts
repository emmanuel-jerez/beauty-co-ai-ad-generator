import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OutboxEvent } from "~/lib/db/db.types";
import { runOnTestClock } from "~/lib/effect/test-execution.server";
import type { OutboxConsumer } from "~/lib/outbox/outbox.types";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { ASSET_PROCESSING_REQUESTED_EVENT_TYPE } from "~/schemas/asset";
import {
  outboxEventIdSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";
import {
  quarantinePathnameSchema,
  STORAGE_CONTENT_TYPES,
} from "~/schemas/storage";

import {
  assetProcessingConsumer,
  assetProcessingOutboxConsumer,
} from "./processing-consumer.server";
import { ASSET_PROCESSING_TIMEOUT_MS } from "./processing-policy";
import { SandboxService, type ProcessingSandbox } from "./sandbox.server";
import type {
  AssetProcessingDao,
  ClaimAssetForProcessingResult,
} from "./processing.types";

const ASSET_ID = "55555555-5555-4555-8555-555555555555";

function event(payload: Record<string, unknown>): OutboxEvent {
  return {
    id: outboxEventIdSchema.parse("66666666-6666-4666-8666-666666666666"),
    eventType: ASSET_PROCESSING_REQUESTED_EVENT_TYPE,
    idempotencyKey: outboxIdempotencyKeySchema.parse(
      `${ASSET_PROCESSING_REQUESTED_EVENT_TYPE}:${ASSET_ID}`,
    ),
    payload,
    status: "pending",
    attempts: 1,
    availableAt: new Date("2026-08-23T00:00:00.000Z"),
    claimedAt: new Date("2026-08-23T00:00:00.000Z"),
    dispatchedAt: null,
    lastError: null,
    createdAt: new Date("2026-08-23T00:00:00.000Z"),
    updatedAt: new Date("2026-08-23T00:00:00.000Z"),
  };
}

function dao(claim: ClaimAssetForProcessingResult): AssetProcessingDao {
  return {
    claimForProcessing: vi.fn(() => Promise.resolve(claim)),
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

/** A sandbox nobody ever gets to, for the paths that must not reach one. */
function unreachableSandboxLayer(): Layer.Layer<SandboxService> {
  return Layer.succeed(SandboxService, {
    acquire: () =>
      Effect.die(new Error("no sandbox should have been started here")),
  });
}

function hangingSandboxLayer(started: () => void): Layer.Layer<SandboxService> {
  return Layer.succeed(SandboxService, {
    acquire: () =>
      Effect.acquireRelease(
        Effect.sync((): ProcessingSandbox => {
          const sandbox: ProcessingSandbox = {
            installDecoder: () => Effect.async<never>(() => started()),
            denyNetwork: () => Effect.void,
            transferOriginal: () => Effect.void,
            decode: () => Effect.never,
            collectDerivative: () => Effect.never,
          };
          return sandbox;
        }),
        () => Effect.void,
      ),
  });
}

function consumerFor(input: {
  readonly dao: AssetProcessingDao;
  readonly sandbox: Layer.Layer<SandboxService>;
  readonly timeoutMs?: number;
}): OutboxConsumer {
  return assetProcessingConsumer({
    dao: input.dao,
    blob: blobGateway(),
    sandbox: input.sandbox,
    allowedContentTypes: STORAGE_CONTENT_TYPES,
    maximumOriginalBytes: 1024,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("the asset processing outbox consumer", () => {
  it("refuses a payload it cannot read, without spending retries on it", async () => {
    const consumer = consumerFor({
      dao: dao({ status: "not-found" }),
      sandbox: unreachableSandboxLayer(),
    });

    const error = await Effect.runPromise(
      Effect.flip(consumer(event({ notAnAsset: true }))),
    );

    expect(error.classification).toBe("invariant");
    expect(error.eventType).toBe(ASSET_PROCESSING_REQUESTED_EVENT_TYPE);
  });

  it("never echoes the payload into the failure it reports", async () => {
    const consumer = consumerFor({
      dao: dao({ status: "not-found" }),
      sandbox: unreachableSandboxLayer(),
    });

    const error = await Effect.runPromise(
      Effect.flip(
        consumer(event({ assetId: "not-a-uuid", note: "sensitive" })),
      ),
    );

    expect(error.message).not.toContain("sensitive");
    expect(error.message).not.toContain("not-a-uuid");
  });

  it("reports success for a rejected upload, because the pipeline did its job", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const processingDao = dao({
      status: "claimed",
      work: {
        assetId: ASSET_ID,
        pathname: quarantinePathnameSchema.parse(
          `quarantine/${ASSET_ID}/original.png`,
        ),
        contentType: "image/png",
      },
    });
    const consumer = assetProcessingConsumer({
      dao: processingDao,
      blob: blobGateway(),
      sandbox: unreachableSandboxLayer(),
      // Narrowed so the asset is refused before a sandbox is ever needed.
      allowedContentTypes: ["image/jpeg"],
      maximumOriginalBytes: 1024,
    });

    await Effect.runPromise(consumer(event({ assetId: ASSET_ID })));

    expect(processingDao.recordRejected).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("rejected asset="),
    );
  });

  it("reports success for a replayed event whose asset is already terminal", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const consumer = consumerFor({
      dao: dao({ status: "already-terminal", processingStatus: "ready" }),
      sandbox: unreachableSandboxLayer(),
    });

    await Effect.runPromise(consumer(event({ assetId: ASSET_ID })));

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("skipped asset="),
    );
  });

  it("logs identifiers and a state, never a filename or a reason sentence", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const consumer = consumerFor({
      dao: dao({ status: "already-terminal", processingStatus: "rejected" }),
      sandbox: unreachableSandboxLayer(),
    });

    await Effect.runPromise(consumer(event({ assetId: ASSET_ID })));

    const line: string = String(vi.mocked(logged).mock.calls[0]?.[0] ?? "");
    expect(line).toContain(ASSET_ID);
    expect(line).toContain("event=");
    expect(line.length).toBeLessThan(200);
  });

  it("passes a terminal claim failure through as terminal, so it is not retried", async () => {
    const consumer = consumerFor({
      dao: dao({ status: "not-found" }),
      sandbox: unreachableSandboxLayer(),
    });

    const error = await Effect.runPromise(
      Effect.flip(consumer(event({ assetId: ASSET_ID }))),
    );

    expect(error.classification).toBe("terminal");
  });

  it("turns the per-asset deadline into a transient failure the outbox will retry", async () => {
    // On Effect's test clock, so the deadline under test is the policy's own
    // two minutes rather than a millisecond stand-in: nothing here waits.
    const started = vi.fn();
    const consumer = consumerFor({
      dao: dao({
        status: "claimed",
        work: {
          assetId: ASSET_ID,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${ASSET_ID}/original.png`,
          ),
          contentType: "image/png",
        },
      }),
      sandbox: hangingSandboxLayer(() => {
        started();
      }),
    });

    const error = await runOnTestClock(
      Effect.flip(consumer(event({ assetId: ASSET_ID }))),
      ASSET_PROCESSING_TIMEOUT_MS,
    );

    expect(started).toHaveBeenCalledOnce();
    expect(error.classification).toBe("transient");
    expect(error.message).toContain("did not finish");
  });

  it("uses a caller's deadline in place of the policy default", async () => {
    // The option exists so a caller can name a shorter deadline than the
    // route's budget implies. Advancing only as far as that deadline ends the
    // attempt at all only because the override replaced the default.
    const CALLER_MS = 5_000;
    const consumer = consumerFor({
      dao: dao({
        status: "claimed",
        work: {
          assetId: ASSET_ID,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${ASSET_ID}/original.png`,
          ),
          contentType: "image/png",
        },
      }),
      sandbox: hangingSandboxLayer(() => {}),
      timeoutMs: CALLER_MS,
    });

    const error = await runOnTestClock(
      Effect.flip(consumer(event({ assetId: ASSET_ID }))),
      CALLER_MS,
    );

    expect(error.classification).toBe("transient");
  });
});

describe("the consumer the scheduled route installs", () => {
  /**
   * Constructed with no storage variables present at all. Building it must not
   * throw: the dispatch sweep handles every event type in the queue, and a
   * deployment missing a storage variable must still be able to dispatch its
   * neighbours.
   */
  it("can be built on a deployment with no storage configuration", () => {
    expect(() =>
      assetProcessingOutboxConsumer({ dao: dao({ status: "not-found" }) }),
    ).not.toThrow();
  });

  it("reports a terminal failure when storage cannot be read, and logs the diagnosis", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const original: string | undefined = process.env["BLOB_STORE_ID"];
    delete process.env["BLOB_STORE_ID"];

    try {
      const error = await Effect.runPromise(
        Effect.flip(
          assetProcessingOutboxConsumer({ dao: dao({ status: "not-found" }) })(
            event({ assetId: ASSET_ID }),
          ),
        ),
      );

      expect(error.classification).toBe("terminal");
      expect(error.message).toBe(
        "Asset processing cannot reach private storage on this deployment.",
      );
      // The specifics name the variable and what was expected of it, never a
      // value, and they stay in the log rather than on the persisted event.
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining("BLOB_STORE_ID"),
      );
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining("level=ERROR"),
      );
    } finally {
      if (original === undefined) {
        delete process.env["BLOB_STORE_ID"];
      } else {
        process.env["BLOB_STORE_ID"] = original;
      }
    }
  });
});
