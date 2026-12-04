import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OutboxEvent } from "~/lib/db/db.types";
import { ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE } from "~/schemas/asset";
import {
  outboxEventIdSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";
import {
  retrievalEnvironmentSchema,
  retrievalProjectionIdSchema,
} from "~/schemas/retrieval-projection";

import { retrievalProjectionAbsenceConsumer } from "./retrieval-projection-consumer.server";
import { RetrievalProjectionError } from "./retrieval-projection-errors.server";
import type { RetrievalProjectionSynchronizer } from "./retrieval-projection-reconciler.server";
import type { RetrievalProjectionDao } from "./retrieval-projection.types";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const PROJECTION_ID = retrievalProjectionIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const ENVIRONMENT = retrievalEnvironmentSchema.parse("test");

function event(payload: Record<string, unknown>): OutboxEvent {
  return {
    id: outboxEventIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    eventType: ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
    idempotencyKey: outboxIdempotencyKeySchema.parse(
      `${ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE}:${ASSET_ID}`,
    ),
    payload,
    status: "dispatching",
    attempts: 1,
    availableAt: new Date("2026-08-26T20:00:00.000Z"),
    claimedAt: new Date("2026-08-26T20:00:00.000Z"),
    dispatchedAt: null,
    lastError: null,
    createdAt: new Date("2026-08-26T20:00:00.000Z"),
    updatedAt: new Date("2026-08-26T20:00:00.000Z"),
  };
}

function dao(): RetrievalProjectionDao {
  return {
    reconcileDesired: vi.fn(),
    requestAssetAbsent: vi.fn(async () => [PROJECTION_ID]),
    listSyncCandidates: vi.fn(),
    claim: vi.fn(),
    prepareOperation: vi.fn(),
    recordFileCreated: vi.fn(),
    recordAttached: vi.fn(),
    recordRepairDetached: vi.fn(),
    recordReady: vi.fn(),
    recordIndexing: vi.fn(),
    recordAbsent: vi.fn(),
    resetProviderState: vi.fn(),
    recordFailure: vi.fn(),
    listInventory: vi.fn(),
    beginProviderRepair: vi.fn(),
  };
}

function synchronizer(): RetrievalProjectionSynchronizer {
  return {
    syncProjection: vi.fn(async () => "absent" as const),
    reconcileProviderDrift: vi.fn(),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("retrieval projection absence consumer", () => {
  it("records desired absence before synchronizing each affected projection", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const projections = dao();
    const projectionSynchronizer = synchronizer();
    const consume = retrievalProjectionAbsenceConsumer({
      dao: projections,
      synchronizer: projectionSynchronizer,
      environment: ENVIRONMENT,
    });

    await Effect.runPromise(consume(event({ assetId: ASSET_ID })));

    expect(projections.requestAssetAbsent).toHaveBeenCalledWith({
      assetId: ASSET_ID,
      environment: ENVIRONMENT,
    });
    expect(projectionSynchronizer.syncProjection).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      signal: expect.any(AbortSignal),
    });
    expect(
      vi.mocked(projections.requestAssetAbsent).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(projectionSynchronizer.syncProjection).mock
        .invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("fails malformed intent as an invariant without echoing payload", async () => {
    const consume = retrievalProjectionAbsenceConsumer({
      dao: dao(),
      synchronizer: synchronizer(),
      environment: ENVIRONMENT,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event({ secret: "do-not-repeat" }))),
    );

    expect(error.classification).toBe("invariant");
    expect(error.message).not.toContain("do-not-repeat");
  });

  it("preserves a classified projection failure for the outbox retry policy", async () => {
    const projectionSynchronizer = synchronizer();
    vi.mocked(projectionSynchronizer.syncProjection).mockRejectedValue(
      new RetrievalProjectionError({
        classification: "transient",
        code: "rate_limited",
        message: "OpenAI rate-limited retrieval projection.",
        projectionId: PROJECTION_ID,
      }),
    );
    const consume = retrievalProjectionAbsenceConsumer({
      dao: dao(),
      synchronizer: projectionSynchronizer,
      environment: ENVIRONMENT,
    });

    const error = await Effect.runPromise(
      Effect.flip(consume(event({ assetId: ASSET_ID }))),
    );

    expect(error).toMatchObject({
      classification: "transient",
      eventType: ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
    });
  });
});
