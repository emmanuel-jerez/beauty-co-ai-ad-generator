import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OutboxEvent } from "~/lib/db/db.types";
import type { BlobGateway } from "~/lib/storage/storage.types";
import {
  IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE,
  imageRepresentationJobIdSchema,
  type ImageVisualProfile,
} from "~/schemas/image-representation";
import {
  outboxEventIdSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";
import { derivativePathnameSchema } from "~/schemas/storage";
import { sha256ChecksumSchema } from "~/schemas/asset";

import { imageRepresentationConsumer } from "./image-representation-consumer.server";
import { OpenAIImageProfileError } from "./image-representation-errors.server";
import {
  CURRENT_IMAGE_REPRESENTATION,
  type ImageRepresentationExecutionContract,
} from "./image-representation-policy";
import type {
  ClaimImageRepresentationResult,
  ImageProfileProvider,
  ImageRepresentationDao,
  ImageRepresentationWork,
} from "./image-representation.types";

const ASSET_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = imageRepresentationJobIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const CHECKSUM = sha256ChecksumSchema.parse("a".repeat(64));
const NEXT_IMAGE_REPRESENTATION = {
  kind: "visual_profile",
  representationVersion: "visual-profile-v2",
  schemaVersion: "visual-profile-schema-v2",
  promptVersion: "visual-profile-prompt-v2",
  modelRouteVersion: "image-enrichment-route-v2",
  imageDetail: "high",
  maxOutputTokens: 4_000,
} as const satisfies ImageRepresentationExecutionContract;
const WORK: ImageRepresentationWork = {
  jobId: JOB_ID,
  assetId: ASSET_ID,
  sourceChecksumSha256: CHECKSUM,
  representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
  retryGeneration: 0,
  pathname: derivativePathnameSchema.parse(`previews/${ASSET_ID}/preview.webp`),
  contentType: "image/webp",
};
const PROFILE: ImageVisualProfile = {
  visibleText: [],
  subjects: [{ description: "Bottle", confidence: "high" }],
  products: [],
  composition: {
    summary: "Centered",
    focalPoint: "Bottle",
    layout: "Portrait",
    confidence: "high",
  },
  colors: [],
  styles: [],
  creativeSignals: {
    funnelStages: ["unknown"],
    themes: [],
    callsToAction: [],
    confidence: "low",
  },
  uncertaintyNotes: ["Product identity is not authoritative."],
};

function event(payload: Record<string, unknown>, attempts = 1): OutboxEvent {
  const retryGeneration =
    typeof payload["retryGeneration"] === "number"
      ? payload["retryGeneration"]
      : 0;
  return {
    id: outboxEventIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    eventType: IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE,
    idempotencyKey: outboxIdempotencyKeySchema.parse(
      `${IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE}:${JOB_ID}:${String(retryGeneration)}`,
    ),
    payload,
    status: "dispatching",
    attempts,
    availableAt: new Date("2026-08-25T00:00:00.000Z"),
    claimedAt: new Date("2026-08-25T00:00:00.000Z"),
    dispatchedAt: null,
    lastError: null,
    createdAt: new Date("2026-08-25T00:00:00.000Z"),
    updatedAt: new Date("2026-08-25T00:00:00.000Z"),
  };
}

function payload(
  representationVersion: string = CURRENT_IMAGE_REPRESENTATION.representationVersion,
): Record<string, unknown> {
  return {
    jobId: JOB_ID,
    assetId: ASSET_ID,
    sourceChecksumSha256: CHECKSUM,
    representationVersion,
    retryGeneration: 0,
  };
}

function dao(
  claim: ClaimImageRepresentationResult = { status: "claimed", work: WORK },
): ImageRepresentationDao {
  return {
    claim: vi.fn(async () => claim),
    recordReady: vi.fn(async () => true),
    recordAttemptFailure: vi.fn(async () => undefined),
    reconcileFailedDeliveries: vi.fn(async () => 0),
    reconcileCurrent: vi.fn(async () => 0),
    retryFailed: vi.fn(async () => ({ status: "queued" as const })),
  };
}

function blob(): BlobGateway {
  return {
    issueUploadToken: vi.fn(),
    createReadGrant: vi.fn(),
    head: vi.fn(),
    headIfExists: vi.fn(),
    readBytes: vi.fn(async () => new Uint8Array([9, 8, 7])),
    writeBytes: vi.fn(),
    delete: vi.fn(),
  };
}

function provider(): ImageProfileProvider {
  return {
    analyze: vi.fn(async () => ({
      responseId: "resp_123",
      model: "gpt-evaluated",
      profile: PROFILE,
      usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
    })),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("image-representation outbox consumer", () => {
  it("reads only the safe preview and records one immutable result", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const representationDao = dao();
    const storage = blob();
    const imageProvider = provider();
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob: () => storage,
      provider: () => imageProvider,
    });

    await Effect.runPromise(consume(event(payload())));

    expect(storage.readBytes).toHaveBeenCalledWith(
      WORK.pathname,
      20 * 1024 * 1024,
      expect.any(AbortSignal),
    );
    expect(imageProvider.analyze).toHaveBeenCalledWith({
      jobId: JOB_ID,
      contract: CURRENT_IMAGE_REPRESENTATION,
      operationId: event(payload()).idempotencyKey,
      imageBytes: new Uint8Array([9, 8, 7]),
      contentType: "image/webp",
      signal: expect.any(AbortSignal),
    });
    expect(representationDao.recordReady).toHaveBeenCalledWith(
      expect.objectContaining({
        work: WORK,
        contract: CURRENT_IMAGE_REPRESENTATION,
        responseId: "resp_123",
        model: "gpt-evaluated",
        profile: PROFILE,
        searchableMarkdown: expect.stringContaining("Derived visual profile"),
      }),
    );
    expect(representationDao.recordAttemptFailure).not.toHaveBeenCalled();
  });

  it("keeps one provider operation identity for replay and rotates it for a manual retry", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const representationDao = dao();
    representationDao.claim = vi.fn(async (input) => ({
      status: "claimed" as const,
      work: { ...WORK, retryGeneration: input.retryGeneration },
    }));
    const imageProvider = provider();
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob,
      provider: () => imageProvider,
    });
    const initial = event(payload());
    const retriedPayload = { ...payload(), retryGeneration: 1 };
    const manualRetry = event(retriedPayload);

    await Effect.runPromise(consume(initial));
    await Effect.runPromise(consume(initial));
    await Effect.runPromise(consume(manualRetry));

    expect(imageProvider.analyze).toHaveBeenCalledTimes(3);
    expect(vi.mocked(imageProvider.analyze).mock.calls).toEqual([
      [expect.objectContaining({ operationId: initial.idempotencyKey })],
      [expect.objectContaining({ operationId: initial.idempotencyKey })],
      [expect.objectContaining({ operationId: manualRetry.idempotencyKey })],
    ]);
    expect(manualRetry.idempotencyKey).not.toBe(initial.idempotencyKey);
  });

  it("skips a replay that already reached ready", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const representationDao = dao({ status: "already-ready" });
    const storage = blob();
    const imageProvider = provider();
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob: () => storage,
      provider: () => imageProvider,
    });

    await Effect.runPromise(consume(event(payload())));

    expect(storage.readBytes).not.toHaveBeenCalled();
    expect(imageProvider.analyze).not.toHaveBeenCalled();
  });

  it("returns malformed events as invariant failures without echoing payload", async () => {
    const consume = imageRepresentationConsumer({
      dao: dao(),
      blob,
      provider,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event({ secret: "do-not-repeat" }))),
    );

    expect(error.classification).toBe("invariant");
    expect(error.message).not.toContain("do-not-repeat");
  });

  it.each([
    [
      "queued older work under a newer deployment",
      NEXT_IMAGE_REPRESENTATION,
      CURRENT_IMAGE_REPRESENTATION.representationVersion,
    ],
    [
      "newer work under an older deployment",
      CURRENT_IMAGE_REPRESENTATION,
      NEXT_IMAGE_REPRESENTATION.representationVersion,
    ],
  ] as const)(
    "leaves %s available without claiming the job or contacting adapters",
    async (_case, contract, requestedVersion) => {
      const representationDao = dao();
      const imageProvider = provider();
      const storage = blob();
      const consume = imageRepresentationConsumer({
        dao: representationDao,
        blob: () => storage,
        provider: () => imageProvider,
        contract,
      });

      const error = await Effect.runPromise(
        Effect.flip(consume(event(payload(requestedVersion)))),
      );

      expect(error.classification).toBe("transient");
      expect(error.message).toMatch(/does not implement/u);
      expect(representationDao.claim).not.toHaveBeenCalled();
      expect(storage.readBytes).not.toHaveBeenCalled();
      expect(imageProvider.analyze).not.toHaveBeenCalled();
    },
  );

  it("keeps a DAO-reported contract mismatch on the durable retry ladder", async () => {
    const representationDao = dao({ status: "unsupported-version" });
    const imageProvider = provider();
    const storage = blob();
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob: () => storage,
      provider: () => imageProvider,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event(payload()))),
    );

    expect(error.classification).toBe("transient");
    expect(storage.readBytes).not.toHaveBeenCalled();
    expect(imageProvider.analyze).not.toHaveBeenCalled();
  });

  it("returns a transient provider failure to pending durable retry state", async () => {
    const representationDao = dao();
    const imageProvider: ImageProfileProvider = {
      analyze: vi.fn(async () =>
        Promise.reject(
          new OpenAIImageProfileError({
            classification: "transient",
            code: "rate_limited",
            message: "OpenAI rate-limited image enrichment.",
          }),
        ),
      ),
    };
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob,
      provider: () => imageProvider,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event(payload(), 1))),
    );

    expect(error.classification).toBe("transient");
    expect(representationDao.recordAttemptFailure).toHaveBeenCalledWith({
      work: WORK,
      terminal: false,
      errorCode: "rate_limited",
    });
  });

  it("makes the last durable attempt visible as failed", async () => {
    const representationDao = dao();
    const imageProvider: ImageProfileProvider = {
      analyze: vi.fn(async () =>
        Promise.reject(
          new OpenAIImageProfileError({
            classification: "transient",
            code: "provider_server",
            message: "OpenAI is temporarily unavailable.",
          }),
        ),
      ),
    };
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob,
      provider: () => imageProvider,
    });

    await Effect.runPromise(Effect.flip(consume(event(payload(), 5))));

    expect(representationDao.recordAttemptFailure).toHaveBeenCalledWith({
      work: WORK,
      terminal: true,
      errorCode: "provider_server",
    });
  });

  it("makes a provider refusal visible immediately without reversing approval", async () => {
    const representationDao = dao();
    const imageProvider: ImageProfileProvider = {
      analyze: vi.fn(async () =>
        Promise.reject(
          new OpenAIImageProfileError({
            classification: "terminal",
            code: "provider_refusal",
            message: "OpenAI refused the image.",
          }),
        ),
      ),
    };
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob,
      provider: () => imageProvider,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event(payload(), 1))),
    );

    expect(error.classification).toBe("terminal");
    expect(representationDao.recordAttemptFailure).toHaveBeenCalledWith({
      work: WORK,
      terminal: true,
      errorCode: "provider_refusal",
    });
  });

  it("does not disguise an unexpected provider bug as retryable state", async () => {
    const representationDao = dao();
    const defect = new Error("unexpected provider implementation bug");
    const consume = imageRepresentationConsumer({
      dao: representationDao,
      blob,
      provider: () => ({ analyze: vi.fn(async () => Promise.reject(defect)) }),
    });

    await expect(Effect.runPromise(consume(event(payload())))).rejects.toThrow(
      "unexpected provider implementation bug",
    );
    expect(representationDao.recordAttemptFailure).not.toHaveBeenCalled();
  });
});
