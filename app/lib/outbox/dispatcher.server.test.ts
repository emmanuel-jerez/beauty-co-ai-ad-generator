import { inspect } from "node:util";

import { DatabaseError } from "@neondatabase/serverless";
import { DrizzleQueryError } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as TestClock from "effect/TestClock";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OutboxEvent } from "~/lib/db/db.types";
import { UnexpectedBoundaryError } from "~/lib/effect/execution-boundary.server";
import {
  interruptOnceStarted,
  runOnTestClock,
  runWithTestClock,
} from "~/lib/effect/test-execution.server";
import {
  outboxEventIdSchema,
  outboxEventTypeSchema,
  outboxIdempotencyKeySchema,
  type OutboxEventId,
  type OutboxEventType,
} from "~/schemas/outbox";

import {
  DEFAULT_MAX_OUTBOX_ATTEMPTS,
  OUTBOX_CLAIM_TIMEOUT_MS,
} from "./dispatch-policy";
import {
  type DispatchOutboxEffectOptions,
  dispatchOutboxBatch,
  dispatchOutboxBatchEffect,
  reconcileOutboxClaims,
  sweepOutbox,
  sweepOutboxEffect,
} from "./dispatcher.server";
import {
  OutboxClaimError,
  OutboxConsumerError,
  type OutboxFailureClassification,
  type OutboxPersistenceError,
} from "./outbox-errors.server";
import {
  OutboxDaoService,
  outboxDaoLayer,
  outboxServicesLayer,
} from "./outbox-services.server";
import type {
  OutboxClaimInput,
  OutboxConsumer,
  OutboxDao,
  OutboxDispatchSummary,
  OutboxWorkloadPolicy,
} from "./outbox.types";

const NOW = new Date("2026-08-18T12:00:00.000Z");
const TEST_EVENT_TYPE: OutboxEventType = outboxEventTypeSchema.parse(
  "generation.run.requested",
);
const TEST_CONSUMER_ATTEMPT_TIMEOUT_MS = 135_000;
const TEST_WORKLOAD_POLICY = {
  eventTypes: [TEST_EVENT_TYPE],
  claimLimit: 25,
  concurrency: 1,
  consumerAttemptTimeoutMs: TEST_CONSUMER_ATTEMPT_TIMEOUT_MS,
  inProcessConsumerRetries: 1,
} satisfies OutboxWorkloadPolicy;

function dispatchOptions(
  overrides: Partial<DispatchOutboxEffectOptions> = {},
): DispatchOutboxEffectOptions {
  return { ...TEST_WORKLOAD_POLICY, now: NOW, ...overrides };
}

/** Stands in for the credentials a driver error carries in its own message. */
const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";

function eventId(value: string): OutboxEventId {
  return outboxEventIdSchema.parse(value);
}

function databaseFailure(message: string, code: string): DrizzleQueryError {
  const error = new DatabaseError(message, 0, "error");
  error.code = code;
  return new DrizzleQueryError("private query", [], error);
}

function outboxEvent(overrides: Partial<OutboxEvent> = {}): OutboxEvent {
  return {
    id: eventId("00000000-0000-4000-8000-000000000001"),
    idempotencyKey: outboxIdempotencyKeySchema.parse(
      "generation.run.requested:run-1",
    ),
    eventType: TEST_EVENT_TYPE,
    payload: {},
    status: "dispatching",
    attempts: 1,
    availableAt: NOW,
    claimedAt: NOW,
    dispatchedAt: null,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function consumerError(
  event: OutboxEvent,
  classification: OutboxFailureClassification,
  message: string,
): OutboxConsumerError {
  return new OutboxConsumerError({
    classification,
    eventId: event.id,
    eventType: event.eventType,
    message,
  });
}

interface FakeDao extends OutboxDao {
  readonly dispatched: string[];
  readonly retried: Array<{ id: string; error: string; availableAt: Date }>;
  readonly failed: Array<{ id: string; error: string; now: Date }>;
  readonly released: Array<{
    eventTypes: ReadonlyArray<OutboxEventType>;
    claimedBefore: Date;
    maxAttempts: number;
    now: Date;
  }>;
  readonly claimRequests: OutboxClaimInput[];
  readonly unclaimed: Set<string>;
}

function fakeDao(claimable: OutboxEvent[]): FakeDao {
  const dispatched: string[] = [];
  const retried: Array<{ id: string; error: string; availableAt: Date }> = [];
  const failed: Array<{ id: string; error: string; now: Date }> = [];
  const released: Array<{
    eventTypes: ReadonlyArray<OutboxEventType>;
    claimedBefore: Date;
    maxAttempts: number;
    now: Date;
  }> = [];
  const claimRequests: OutboxClaimInput[] = [];
  const unclaimed = new Set(claimable.map((event) => event.id));

  return {
    dispatched,
    retried,
    failed,
    released,
    claimRequests,
    unclaimed,
    claimDueEvents(input) {
      claimRequests.push(input);
      const claimed = claimable
        .filter(
          (event) =>
            unclaimed.has(event.id) &&
            input.eventTypes.includes(event.eventType),
        )
        .slice(0, input.limit);
      for (const event of claimed) unclaimed.delete(event.id);
      return Promise.resolve(claimed);
    },
    markDispatched({ id }) {
      dispatched.push(id);
      return Promise.resolve();
    },
    markRetry(input) {
      retried.push({ ...input });
      return Promise.resolve();
    },
    markFailed(input) {
      failed.push({ ...input });
      return Promise.resolve();
    },
    releaseStalledClaims(input) {
      released.push({ ...input });
      return Promise.resolve({ requeued: 0, failed: 0 });
    },
  };
}

const acceptedConsumer: OutboxConsumer = () => Effect.succeed(undefined);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("dispatchOutboxBatch", () => {
  it("reports an empty queue without touching the consumer", async () => {
    const consumer = vi.fn<OutboxConsumer>(() =>
      Effect.die(new Error("must not be called")),
    );

    const summary = await dispatchOutboxBatch(fakeDao([]), {
      ...dispatchOptions(),
      consumer,
    });

    expect(summary).toEqual({
      claimed: 0,
      dispatched: 0,
      retried: 0,
      failed: 0,
    });
    expect(consumer).not.toHaveBeenCalled();
  });

  it("marks an accepted event dispatched exactly once", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);
    const consumer = vi.fn<OutboxConsumer>(() => Effect.succeed(undefined));

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer,
    });

    expect(consumer).toHaveBeenCalledTimes(1);
    expect(dao.dispatched).toEqual([event.id]);
    expect(summary.dispatched).toBe(1);
  });

  it("retries only a transient consumer failure inside the current claim", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);
    let calls = 0;
    const consumer: OutboxConsumer = (candidate) => {
      calls += 1;
      return calls === 1
        ? Effect.fail(consumerError(candidate, "transient", "timed out"))
        : Effect.succeed(undefined);
    };

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer,
    });

    expect(calls).toBe(2);
    expect(summary.dispatched).toBe(1);
    expect(dao.retried).toEqual([]);
    expect(event.attempts).toBe(1);
  });

  it("uses the persisted retry policy after the in-process schedule is exhausted", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);
    const consumer = vi.fn<OutboxConsumer>((candidate) =>
      Effect.fail(consumerError(candidate, "transient", "provider timed out")),
    );

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer,
    });

    expect(consumer).toHaveBeenCalledTimes(2);
    expect(dao.retried).toHaveLength(1);
    expect(dao.retried[0]?.error).toBe("provider timed out");
    expect(summary.retried).toBe(1);
    expect(event.attempts).toBe(1);
  });

  it.each(["terminal", "invariant"] as const)(
    "does not retry a %s consumer failure",
    async (classification) => {
      const event = outboxEvent();
      const dao = fakeDao([event]);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const consumer = vi.fn<OutboxConsumer>((candidate) =>
        Effect.fail(
          consumerError(candidate, classification, "cannot be delivered"),
        ),
      );

      const summary = await dispatchOutboxBatch(dao, {
        ...dispatchOptions(),
        consumer,
      });

      expect(consumer).toHaveBeenCalledTimes(1);
      expect(dao.failed).toEqual([
        { id: event.id, error: "cannot be delivered", now: NOW },
      ]);
      expect(summary.failed).toBe(1);
      expect(logged).toHaveBeenCalledOnce();
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining("level=ERROR"),
      );
    },
  );

  it("keeps going when one event has an expected consumer failure", async () => {
    const bad = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000a"),
    });
    const good = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000b"),
    });
    const dao = fakeDao([bad, good]);

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer: (event) =>
        event.id === bad.id
          ? Effect.fail(consumerError(event, "transient", "provider timed out"))
          : Effect.succeed(undefined),
    });

    expect(dao.dispatched).toEqual([good.id]);
    expect(dao.retried.map((entry) => entry.id)).toEqual([bad.id]);
    expect(summary).toEqual({
      claimed: 2,
      dispatched: 1,
      retried: 1,
      failed: 0,
    });
  });

  it("truncates a safe consumer failure long enough to swamp a row listing", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);

    await dispatchOutboxBatch(dao, {
      ...dispatchOptions({ inProcessConsumerRetries: 0 }),
      consumer: (candidate) =>
        Effect.fail(consumerError(candidate, "transient", "x".repeat(900))),
    });

    expect((dao.retried[0]?.error ?? "").length).toBeLessThan(600);
  });

  it("gives up terminally once the durable attempt budget is spent", async () => {
    const spent = outboxEvent({ attempts: DEFAULT_MAX_OUTBOX_ATTEMPTS });
    const dao = fakeDao([spent]);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer: (event) =>
        Effect.fail(consumerError(event, "transient", "still broken")),
    });

    expect(dao.retried).toEqual([]);
    expect(dao.failed).toEqual([
      { id: spent.id, error: "still broken", now: NOW },
    ]);
    expect(summary.failed).toBe(1);
    expect(logged).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("level=ERROR"));
  });

  it("asks for only as many events as it can handle", async () => {
    const dao = fakeDao([outboxEvent(), outboxEvent(), outboxEvent()]);

    const summary = await dispatchOutboxBatch(dao, {
      ...dispatchOptions({ claimLimit: 2 }),
      consumer: acceptedConsumer,
    });

    expect(summary.claimed).toBe(2);
  });

  it("parks a newer event for a compatible deployment without manual repair", async () => {
    const futureType: OutboxEventType = outboxEventTypeSchema.parse(
      "asset.enrichment.requested",
    );
    const known = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000a"),
    });
    const future = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000b"),
      eventType: futureType,
    });
    const dao = fakeDao([future, known]);

    const oldDeployment = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer: acceptedConsumer,
    });

    expect(oldDeployment.dispatched).toBe(1);
    expect(dao.dispatched).toEqual([known.id]);
    expect(dao.unclaimed.has(future.id)).toBe(true);
    expect(dao.claimRequests[0]).toEqual({
      eventTypes: [TEST_EVENT_TYPE],
      limit: TEST_WORKLOAD_POLICY.claimLimit,
    });

    const newDeployment = await dispatchOutboxBatch(dao, {
      ...dispatchOptions({ eventTypes: [futureType] }),
      consumer: acceptedConsumer,
    });

    expect(newDeployment.dispatched).toBe(1);
    expect(dao.dispatched).toEqual([known.id, future.id]);
    expect(dao.unclaimed.size).toBe(0);
  });

  it("collects persistence failures while independent records finish", async () => {
    const bad = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000a"),
    });
    const good = outboxEvent({
      id: eventId("00000000-0000-4000-8000-00000000000b"),
    });
    const dao = fakeDao([bad, good]);
    dao.markDispatched = ({ id }): Promise<void> => {
      if (id === bad.id)
        return Promise.reject(databaseFailure("database detail", "08006"));
      dao.dispatched.push(id);
      return Promise.resolve();
    };

    await expect(
      dispatchOutboxBatch(dao, {
        ...dispatchOptions(),
        consumer: acceptedConsumer,
      }),
    ).rejects.toThrow("The outbox could not persist an event outcome.");
    expect(dao.dispatched).toEqual([good.id]);
  });

  it("keeps programming defects out of the expected retry channel", async () => {
    const dao = fakeDao([outboxEvent()]);

    // A defect is neither dispatched nor retried: nothing about the event is
    // known to be wrong, so nothing is persisted about it. What reaches the
    // caller is the boundary's own sentence — the defect itself stops there,
    // which is asserted in app/lib/effect/execution-boundary.server.test.ts.
    await expect(
      dispatchOutboxBatch(dao, {
        ...dispatchOptions(),
        consumer: () => Effect.die(new Error("programming defect")),
      }),
    ).rejects.toThrow(
      "An unexpected internal failure ended the outbox dispatch batch.",
    );
    expect(dao.retried).toEqual([]);
    expect(dao.failed).toEqual([]);
  });

  it("interrupts cooperatively without reporting an ordinary outcome", async () => {
    const dao = fakeDao([outboxEvent()]);

    const exit = await interruptOnceStarted((started) => {
      const consumer: OutboxConsumer = () =>
        Effect.sync(started).pipe(Effect.zipRight(Effect.never));
      return dispatchOutboxBatchEffect(dispatchOptions()).pipe(
        Effect.provide(outboxServicesLayer(dao, consumer)),
      );
    });

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit))
      expect(Cause.isInterrupted(exit.cause)).toBe(true);
    expect(dao.dispatched).toEqual([]);
    expect(dao.retried).toEqual([]);
    expect(dao.failed).toEqual([]);
  });

  it("honours the workload's configured concurrency bound", async () => {
    const dao = fakeDao([
      outboxEvent({ id: eventId("00000000-0000-4000-8000-00000000000a") }),
      outboxEvent({ id: eventId("00000000-0000-4000-8000-00000000000b") }),
      outboxEvent({ id: eventId("00000000-0000-4000-8000-00000000000c") }),
    ]);
    let active = 0;
    let maximumActive = 0;
    // Each event occupies the sweep long enough that a second one starting
    // would have to overlap it. The wait is on the clock the test moves, so
    // three of them cost one adjustment rather than three real pauses.
    const HELD_MS = 1_000;
    const consumer: OutboxConsumer = () =>
      Effect.gen(function* () {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        yield* Effect.sleep(HELD_MS);
        active -= 1;
      });

    await runOnTestClock(
      dispatchOutboxBatchEffect(dispatchOptions({ concurrency: 2 })).pipe(
        Effect.provide(outboxServicesLayer(dao, consumer)),
      ),
      HELD_MS * 3,
    );

    expect(maximumActive).toBe(2);
  });
});

describe("outbox service boundaries", () => {
  it.each([
    ["08006", "transient"],
    ["23505", "invariant"],
  ] as const)(
    "classifies known database failure %s as %s",
    async (code, classification) => {
      const dao = fakeDao([]);
      dao.claimDueEvents = () =>
        Promise.reject(databaseFailure("private database detail", code));
      const error = await Effect.runPromise(
        Effect.gen(function* () {
          const service = yield* OutboxDaoService;
          return yield* Effect.flip(
            service.claimDueEvents({
              eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
              limit: 1,
            }),
          );
        }).pipe(Effect.provide(outboxDaoLayer(dao))),
      );

      expect(error.classification).toBe(classification);
      expect(error.message).toBe("The outbox could not claim due events.");
    },
  );

  it("turns a known claim adapter failure into a safe tagged error", async () => {
    const dao = fakeDao([]);
    dao.claimDueEvents = () =>
      Promise.reject(
        databaseFailure("postgres password=must-not-escape", "08006"),
      );

    await expect(
      dispatchOutboxBatch(dao, {
        ...dispatchOptions(),
        consumer: acceptedConsumer,
      }),
    ).rejects.toThrow("The outbox could not claim due events.");
    await expect(
      dispatchOutboxBatch(dao, {
        ...dispatchOptions(),
        consumer: acceptedConsumer,
      }),
    ).rejects.not.toThrow("must-not-escape");
  });

  it("keeps an unknown DAO rejection in the defect channel", async () => {
    const defect = new Error("claim implementation defect");
    const dao = fakeDao([]);
    dao.claimDueEvents = () => Promise.reject(defect);
    const exit = await Effect.runPromiseExit(
      dispatchOutboxBatchEffect(dispatchOptions()).pipe(
        Effect.provide(outboxServicesLayer(dao, acceptedConsumer)),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const died = Cause.dieOption(exit.cause);
      expect(Option.isSome(died)).toBe(true);
      if (Option.isSome(died)) {
        expect(Cause.originalError(died.value)).toBe(defect);
      }
    }
  });

  it("hands the Promise caller the tagged failure, not a copy of its text", async () => {
    // What the cron route catches is the authored error itself, so it can read
    // `_tag` and `classification` and decide. Flattening it into
    // `new Error(message)` was throwing that away for nothing.
    const dao = fakeDao([]);
    dao.claimDueEvents = () =>
      Promise.reject(databaseFailure("private database detail", "08006"));

    const caught: unknown = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer: acceptedConsumer,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(OutboxClaimError);
    expect(caught instanceof OutboxClaimError ? caught._tag : "").toBe(
      "OutboxClaimError",
    );
    expect(
      caught instanceof OutboxClaimError ? caught.classification : "",
    ).toBe("transient");
    expect(caught instanceof OutboxClaimError ? caught.operation : "").toBe(
      "claim-due",
    );
  });

  it("lets nothing an unrecognized rejection carried reach the Promise caller", async () => {
    // An unrecognized rejection is a defect, and a driver error carries the
    // connection string it failed to use. The cron route logs what it catches,
    // so this is the pair of assertions that keeps that log clean.
    const dao = fakeDao([]);
    dao.claimDueEvents = () =>
      Promise.reject(new Error(`connect failed: ${SENTINEL}`));

    const caught: unknown = await dispatchOutboxBatch(dao, {
      ...dispatchOptions(),
      consumer: acceptedConsumer,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(UnexpectedBoundaryError);
    expect(inspect(caught, { depth: null })).not.toContain(SENTINEL);
  });
});

describe("reconcileOutboxClaims", () => {
  it("looks back one claim timeout and carries the attempt budget", async () => {
    const dao = fakeDao([]);

    await reconcileOutboxClaims(dao, {
      eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
      now: NOW,
      claimTimeoutMs: 60_000,
    });

    expect(dao.released).toEqual([
      {
        eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
        claimedBefore: new Date(NOW.getTime() - 60_000),
        maxAttempts: DEFAULT_MAX_OUTBOX_ATTEMPTS,
        now: NOW,
      },
    ]);
  });

  it("says nothing when there was nothing to recover", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    await reconcileOutboxClaims(fakeDao([]), {
      eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
      now: NOW,
    });

    expect(warned).not.toHaveBeenCalled();
  });

  it("warns when it had to recover something", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dao: OutboxDao = {
      ...fakeDao([]),
      releaseStalledClaims: () => Promise.resolve({ requeued: 2, failed: 1 }),
    };

    const summary = await reconcileOutboxClaims(dao, {
      eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
      now: NOW,
    });

    expect(summary).toEqual({ requeued: 2, failed: 1 });
    expect(warned).toHaveBeenCalledOnce();
    expect(warned).toHaveBeenCalledWith(expect.stringContaining("level=WARN"));
  });

  it("turns a reconciliation adapter failure into a safe claim error", async () => {
    const dao = fakeDao([]);
    dao.releaseStalledClaims = () =>
      Promise.reject(
        databaseFailure("postgres password=must-not-escape", "08006"),
      );

    await expect(
      reconcileOutboxClaims(dao, {
        eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
        now: NOW,
      }),
    ).rejects.toThrow("The outbox could not reconcile abandoned claims.");
    await expect(
      reconcileOutboxClaims(dao, {
        eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
        now: NOW,
      }),
    ).rejects.not.toThrow("must-not-escape");
  });
});

describe("sweepOutbox", () => {
  it("recovers abandoned claims before draining, in one pass", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);

    const summary = await sweepOutbox(dao, {
      ...TEST_WORKLOAD_POLICY,
      now: NOW,
      consumer: acceptedConsumer,
    });

    expect(dao.released).toHaveLength(1);
    expect(summary.dispatch.dispatched).toBe(1);
    expect(summary.reconciled).toEqual({ requeued: 0, failed: 0 });
  });

  it("uses the explicitly registered workload consumer", async () => {
    const consumer = vi.fn<OutboxConsumer>(() => Effect.void);
    const dao = fakeDao([outboxEvent()]);

    const summary = await sweepOutbox(dao, {
      ...TEST_WORKLOAD_POLICY,
      consumer,
    });

    expect(summary.dispatch.dispatched).toBe(1);
    expect(consumer).toHaveBeenCalledOnce();
  });

  it("reads the clock when the sweep runs, not when it was described", async () => {
    // The sweep derives its stalled-claim cutoff from one moment, and that
    // moment has to be the one it ran in. Reading `new Date()` while building
    // the Effect made a program that was described once and run later sweep
    // against the wrong window. The clock moved here is Effect's own, which is
    // the one the sweep reads.
    const describedAt = new Date("2026-08-18T12:00:00.000Z");
    const ranAt = new Date("2026-08-18T13:00:00.000Z");
    const dao = fakeDao([]);

    await runWithTestClock(
      Effect.gen(function* () {
        yield* TestClock.setTime(describedAt);
        const program = sweepOutboxEffect(TEST_WORKLOAD_POLICY);
        yield* TestClock.setTime(ranAt);
        return yield* program.pipe(
          Effect.provide(outboxServicesLayer(dao, acceptedConsumer)),
        );
      }),
    );

    expect(dao.released).toEqual([
      {
        eventTypes: TEST_WORKLOAD_POLICY.eventTypes,
        claimedBefore: new Date(ranAt.getTime() - OUTBOX_CLAIM_TIMEOUT_MS),
        maxAttempts: DEFAULT_MAX_OUTBOX_ATTEMPTS,
        now: ranAt,
      },
    ]);
  });

  it("passes a caller's batch size through", async () => {
    const dao = fakeDao([outboxEvent(), outboxEvent(), outboxEvent()]);

    const summary = await sweepOutbox(dao, {
      ...TEST_WORKLOAD_POLICY,
      now: NOW,
      consumer: acceptedConsumer,
      claimLimit: 1,
    });

    expect(summary.dispatch.claimed).toBe(1);
  });
});

/**
 * What happens to a consumer that never finishes.
 *
 * Not the same failure as one that throws, and until now not a failure at all:
 * the sweep would wait, the platform would kill the invocation at its budget,
 * and the row would be left in `dispatching` with no error, no spent attempt,
 * and nothing an operator could read, until the next sweep's reconciliation
 * noticed the abandoned claim. Bounding the attempt turns it into the ordinary
 * retry the outbox already knows how to handle.
 *
 * These run on Effect's test clock, so the bound under test is the test
 * workload's own 135 seconds rather than a millisecond stand-in that only shows
 * a bound exists.
 * Two attempts at that bound cost one clock adjustment and no real waiting.
 */
describe("a consumer that never finishes", () => {
  // Exactly one attempt and its immediate re-attempt. Neither retry schedule
  // carries backoff — the durable outbox ladder owns that — so twice the bound
  // covers both and nothing more. A schedule that gained a delay would need
  // this to grow with it, and would hang here rather than fail if it did not.
  const BOTH_ATTEMPTS_MS = TEST_CONSUMER_ATTEMPT_TIMEOUT_MS * 2;

  function neverFinishing(
    dao: FakeDao,
  ): Effect.Effect<
    OutboxDispatchSummary,
    OutboxClaimError | OutboxPersistenceError
  > {
    return dispatchOutboxBatchEffect(dispatchOptions()).pipe(
      Effect.provide(outboxServicesLayer(dao, () => Effect.never)),
    );
  }

  it("persists an ordinary retry instead of leaving the claim held", async () => {
    const event = outboxEvent();
    const dao = fakeDao([event]);

    const summary = await runOnTestClock(neverFinishing(dao), BOTH_ATTEMPTS_MS);

    expect(summary).toEqual({
      claimed: 1,
      dispatched: 0,
      retried: 1,
      failed: 0,
    });
    expect(dao.dispatched).toEqual([]);
    expect(dao.retried).toEqual([
      {
        id: event.id,
        error:
          "The outbox consumer did not finish inside the time one invocation allows an attempt.",
        availableAt: new Date(NOW.getTime() + 30_000),
      },
    ]);
  });

  it("bounds each attempt rather than the sequence of them", async () => {
    // The dispatcher's immediate re-attempt is worth having only if the second
    // attempt gets its own deadline; a bound around the retry as a whole would
    // spend the whole budget on the first hung consumer, and the second start
    // below would never happen.
    const dao = fakeDao([outboxEvent()]);
    const started = vi.fn();

    await runOnTestClock(
      dispatchOutboxBatchEffect(
        dispatchOptions({ inProcessConsumerRetries: 1 }),
      ).pipe(
        Effect.provide(
          outboxServicesLayer(dao, () =>
            Effect.sync(started).pipe(Effect.zipRight(Effect.never)),
          ),
        ),
      ),
      BOTH_ATTEMPTS_MS,
    );

    expect(started).toHaveBeenCalledTimes(2);
  });

  it("gives up on the event once its attempt budget is spent", async () => {
    // A consumer that hangs forever must still reach a terminal state rather
    // than being retried indefinitely, for the same reason every other
    // transient failure does.
    const event = outboxEvent({ attempts: DEFAULT_MAX_OUTBOX_ATTEMPTS });
    const dao = fakeDao([event]);

    await runOnTestClock(neverFinishing(dao), BOTH_ATTEMPTS_MS);

    expect(dao.retried).toEqual([]);
    expect(dao.failed).toEqual([
      {
        id: event.id,
        error:
          "The outbox consumer did not finish inside the time one invocation allows an attempt.",
        now: NOW,
      },
    ]);
  });

  it("uses the workload's own attempt bound", async () => {
    // Advancing only as far as this workload's bound ends the attempt at all
    // only because the value travelled with this workload.
    const CALLER_MS = 5_000;
    const dao = fakeDao([outboxEvent()]);

    const summary = await runOnTestClock(
      dispatchOutboxBatchEffect(
        dispatchOptions({ consumerAttemptTimeoutMs: CALLER_MS }),
      ).pipe(Effect.provide(outboxServicesLayer(dao, () => Effect.never))),
      CALLER_MS * 2,
    );

    expect(summary.retried).toBe(1);
  });
});
