import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OutboxEvent } from "~/lib/db/db.types";
import {
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  generationWorkflowIdSchema,
} from "~/schemas/generation";
import {
  outboxEventIdSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";

import {
  generationLaunchConsumer,
  generationCancellationConsumer,
  type GenerationCancellationConsumerDependencies,
  type GenerationLaunchConsumerDependencies,
} from "./launch-consumer.server";

const EVENT_ID = outboxEventIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const WORKFLOW_ID = generationWorkflowIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);

function event(
  payload: Record<string, unknown>,
  eventType = GENERATION_RUN_REQUESTED_EVENT_TYPE,
): OutboxEvent {
  return {
    id: EVENT_ID,
    eventType,
    idempotencyKey: outboxIdempotencyKeySchema.parse(
      `${eventType}:${WORKFLOW_ID}`,
    ),
    payload,
    status: "pending",
    attempts: 1,
    availableAt: new Date("2026-08-31T20:00:00.000Z"),
    claimedAt: new Date("2026-08-31T20:00:00.000Z"),
    dispatchedAt: null,
    lastError: null,
    createdAt: new Date("2026-08-31T20:00:00.000Z"),
    updatedAt: new Date("2026-08-31T20:00:00.000Z"),
  };
}

function dependencies(): GenerationLaunchConsumerDependencies {
  return {
    start: vi.fn(async () => ({ sdkRunId: "wrun_started" })),
    acknowledge: vi.fn(async () => ["wrun_duplicate_1", "wrun_duplicate_2"]),
    cancel: vi.fn(async () => {}),
  };
}

beforeEach(() => vi.restoreAllMocks());

describe("generation launch outbox consumer", () => {
  it("starts from logical outbox identity, records the physical run, then cancels duplicates", async () => {
    const deps = dependencies();
    const payload = {
      workflowId: WORKFLOW_ID,
      continuation: {
        clerkUserId: "user_creator",
        clerkSessionId: "sess_creator",
      },
    };

    await Effect.runPromise(generationLaunchConsumer(deps)(event(payload)));

    expect(deps.start).toHaveBeenCalledExactlyOnceWith({
      logicalLaunchId: `outbox:${EVENT_ID}`,
      launchEventId: EVENT_ID,
      payload,
    });
    expect(deps.acknowledge).toHaveBeenCalledWith({
      workflowId: WORKFLOW_ID,
      sdkRunId: "wrun_started",
      now: expect.any(Date),
    });
    expect(deps.cancel).toHaveBeenCalledTimes(2);
    expect(deps.cancel).toHaveBeenNthCalledWith(1, "wrun_duplicate_1");
    expect(deps.cancel).toHaveBeenNthCalledWith(2, "wrun_duplicate_2");
  });

  it("classifies an unreadable app-owned payload as an invariant failure", async () => {
    const deps = dependencies();
    const error = await Effect.runPromise(
      Effect.flip(
        generationLaunchConsumer(deps)(event({ private: "content" })),
      ),
    );

    expect(error.classification).toBe("invariant");
    expect(error.message).not.toContain("content");
    expect(deps.start).not.toHaveBeenCalled();
  });

  it.each(["start", "acknowledge", "cancel"] as const)(
    "classifies a %s boundary failure as transient recovery work",
    async (operation) => {
      const deps = dependencies();
      vi.mocked(deps[operation]).mockRejectedValueOnce(
        new Error("private provider detail"),
      );
      const error = await Effect.runPromise(
        Effect.flip(
          generationLaunchConsumer(deps)(
            event({
              workflowId: WORKFLOW_ID,
              continuation: {
                clerkUserId: "user_creator",
                clerkSessionId: "sess_creator",
              },
            }),
          ),
        ),
      );

      expect(error.classification).toBe("transient");
      expect(error.message).not.toContain("private provider detail");
    },
  );
});

describe("generation cancellation outbox consumer", () => {
  function cancellationDependencies(): GenerationCancellationConsumerDependencies {
    return {
      request: vi.fn(async () => ["wrun_cancel"]),
      cancel: vi.fn(async () => {}),
      confirm: vi.fn(async () => {}),
    };
  }

  it("reconciles the SDK cancellation before confirming terminal state", async () => {
    const deps = cancellationDependencies();
    await Effect.runPromise(
      generationCancellationConsumer(deps)(
        event(
          { workflowId: WORKFLOW_ID },
          GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
        ),
      ),
    );

    expect(deps.request).toHaveBeenCalledExactlyOnceWith({
      workflowId: WORKFLOW_ID,
      now: expect.any(Date),
    });
    expect(deps.cancel).toHaveBeenCalledExactlyOnceWith("wrun_cancel");
    expect(deps.confirm).toHaveBeenCalledExactlyOnceWith({
      workflowId: WORKFLOW_ID,
      now: expect.any(Date),
    });
    expect(vi.mocked(deps.cancel).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deps.confirm).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each(["request", "cancel", "confirm"] as const)(
    "leaves a %s failure as retryable outbox work",
    async (operation) => {
      const deps = cancellationDependencies();
      vi.mocked(deps[operation]).mockRejectedValueOnce(new Error("private"));
      const error = await Effect.runPromise(
        Effect.flip(
          generationCancellationConsumer(deps)(
            event(
              { workflowId: WORKFLOW_ID },
              GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
            ),
          ),
        ),
      );

      expect(error.classification).toBe("transient");
    },
  );
});
