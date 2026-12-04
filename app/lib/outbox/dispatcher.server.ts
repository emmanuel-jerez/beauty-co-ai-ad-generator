import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Either from "effect/Either";
import * as Schedule from "effect/Schedule";

import type { Database } from "~/lib/db/client.server";
import type { OutboxEvent } from "~/lib/db/db.types";
import { runEffectBoundary } from "~/lib/effect/execution-boundary.server";

import {
  DEFAULT_MAX_OUTBOX_ATTEMPTS,
  OUTBOX_CLAIM_TIMEOUT_MS,
  outboxFailureOutcome,
  stalledClaimCutoff,
} from "./dispatch-policy";
import { OutboxConsumerError } from "./outbox-errors.server";
import type {
  OutboxClaimError,
  OutboxPersistenceError,
} from "./outbox-errors.server";
import { createOutboxDao } from "./outbox.server";
import type { OutboxTerminalFailureProjector } from "./outbox.server";
import {
  OutboxConsumerService,
  OutboxDaoService,
  outboxDaoLayer,
  outboxServicesLayer,
  type OutboxConsumerService as OutboxConsumerServiceType,
  type OutboxDaoService as OutboxDaoServiceType,
} from "./outbox-services.server";
import type {
  OutboxConsumer,
  OutboxDao,
  OutboxDispatchSummary,
  OutboxSweepSummary,
  OutboxWorkload,
  OutboxWorkloadPolicy,
  StalledClaimSummary,
} from "./outbox.types";

export interface DispatchOutboxEffectOptions extends OutboxWorkloadPolicy {
  readonly now: Date;
  readonly maxAttempts?: number;
}

export interface DispatchOutboxOptions extends DispatchOutboxEffectOptions {
  readonly consumer: OutboxConsumer;
}

type DispatchProgramError = OutboxClaimError | OutboxPersistenceError;
type DispatchProgramRequirements =
  OutboxDaoServiceType | OutboxConsumerServiceType;
type RecordDispatchOutcome = "dispatched" | "retried" | "failed";

/** Typed orchestration used by both live and deterministic test Layers. */
export const dispatchOutboxBatchEffect: (
  options: DispatchOutboxEffectOptions,
) => Effect.Effect<
  OutboxDispatchSummary,
  DispatchProgramError,
  DispatchProgramRequirements
> = Effect.fn("outbox.dispatchBatch")(function (
  options: DispatchOutboxEffectOptions,
) {
  return Effect.gen(function* () {
    const dao = yield* OutboxDaoService;
    const consumer = yield* OutboxConsumerService;
    const claimed = yield* dao.claimDueEvents({
      eventTypes: options.eventTypes,
      limit: options.claimLimit,
    });

    // `Either` collects typed persistence failures so a failed record does not
    // prevent an independent neighbour from completing. Defects and Effect
    // interruption still short-circuit and keep their distinct Cause.
    const outcomes = yield* Effect.forEach(
      claimed,
      (event) =>
        processClaimedEvent(dao, consumer, event, options).pipe(Effect.either),
      { concurrency: options.concurrency },
    );

    let dispatched = 0;
    let retried = 0;
    let failed = 0;
    let persistenceFailure: OutboxPersistenceError | undefined;

    for (const outcome of outcomes) {
      if (Either.isLeft(outcome)) {
        persistenceFailure ??= outcome.left;
        continue;
      }
      if (outcome.right === "dispatched") dispatched += 1;
      if (outcome.right === "retried") retried += 1;
      if (outcome.right === "failed") failed += 1;
    }

    if (persistenceFailure !== undefined) {
      return yield* Effect.fail(persistenceFailure);
    }
    return { claimed: claimed.length, dispatched, retried, failed };
  });
});

export async function dispatchOutboxBatch(
  dao: OutboxDao,
  options: DispatchOutboxOptions,
): Promise<OutboxDispatchSummary> {
  return runEffectBoundary(dispatchOutboxBatchEffect(options), {
    operation: "the outbox dispatch batch",
    layer: outboxServicesLayer(dao, options.consumer),
  });
}

export interface ReconcileOutboxOptions {
  readonly eventTypes: OutboxWorkloadPolicy["eventTypes"];
  readonly now: Date;
  readonly claimTimeoutMs?: number;
  readonly maxAttempts?: number;
}

export const reconcileOutboxClaimsEffect: (
  options: ReconcileOutboxOptions,
) => Effect.Effect<
  StalledClaimSummary,
  OutboxClaimError,
  OutboxDaoServiceType
> = Effect.fn("outbox.reconcileClaims")(function (
  options: ReconcileOutboxOptions,
) {
  return Effect.gen(function* () {
    const dao = yield* OutboxDaoService;
    const summary = yield* dao.releaseStalledClaims({
      eventTypes: options.eventTypes,
      claimedBefore: stalledClaimCutoff(
        options.now,
        options.claimTimeoutMs ?? OUTBOX_CLAIM_TIMEOUT_MS,
      ),
      maxAttempts: options.maxAttempts ?? DEFAULT_MAX_OUTBOX_ATTEMPTS,
      now: options.now,
    });

    if (summary.requeued > 0 || summary.failed > 0) {
      yield* Effect.logWarning(
        `[outbox] reconciled abandoned claims: ${String(summary.requeued)} requeued, ${String(summary.failed)} out of attempts`,
      );
    }
    return summary;
  });
});

export async function reconcileOutboxClaims(
  dao: OutboxDao,
  options: ReconcileOutboxOptions,
): Promise<StalledClaimSummary> {
  return runEffectBoundary(reconcileOutboxClaimsEffect(options), {
    operation: "the outbox claim reconciliation",
    layer: outboxDaoLayer(dao),
  });
}

export interface OutboxSweepOptions extends OutboxWorkload {
  readonly now?: Date;
  readonly maxAttempts?: number;
}

export interface RunOutboxSweepOptions extends OutboxSweepOptions {
  readonly projectTerminalFailure?: OutboxTerminalFailureProjector;
}

export const sweepOutboxEffect: (
  options: Omit<OutboxSweepOptions, "consumer">,
) => Effect.Effect<
  OutboxSweepSummary,
  DispatchProgramError,
  DispatchProgramRequirements
> = Effect.fn("outbox.sweep")(function (
  options: Omit<OutboxSweepOptions, "consumer">,
) {
  return Effect.gen(function* () {
    // Read the clock inside the generator, not while building the Effect: a
    // program constructed once and run later — or run twice — would otherwise
    // sweep against the moment it was described. The explicit override stays,
    // and it is how a test pins a fixed moment.
    const now: Date = options.now ?? new Date(yield* Clock.currentTimeMillis);
    const reconciled = yield* reconcileOutboxClaimsEffect({
      eventTypes: options.eventTypes,
      now,
      ...(options.maxAttempts === undefined
        ? {}
        : { maxAttempts: options.maxAttempts }),
    });
    const dispatch = yield* dispatchOutboxBatchEffect({
      now,
      eventTypes: options.eventTypes,
      claimLimit: options.claimLimit,
      concurrency: options.concurrency,
      consumerAttemptTimeoutMs: options.consumerAttemptTimeoutMs,
      inProcessConsumerRetries: options.inProcessConsumerRetries,
      ...(options.maxAttempts === undefined
        ? {}
        : { maxAttempts: options.maxAttempts }),
    });
    return { reconciled, dispatch };
  });
});

export async function sweepOutbox(
  dao: OutboxDao,
  options: OutboxSweepOptions,
): Promise<OutboxSweepSummary> {
  return runEffectBoundary(sweepOutboxEffect(options), {
    operation: "the outbox sweep",
    layer: outboxServicesLayer(dao, options.consumer),
  });
}

/** What the cron route runs. */
export async function runOutboxSweep(
  db: Database,
  options: RunOutboxSweepOptions,
): Promise<OutboxSweepSummary> {
  const { projectTerminalFailure, ...workload } = options;
  return sweepOutbox(
    createOutboxDao(
      db,
      projectTerminalFailure === undefined ? {} : { projectTerminalFailure },
    ),
    workload,
  );
}

const processClaimedEvent: (
  dao: OutboxDaoServiceType,
  consumer: OutboxConsumerServiceType,
  event: OutboxEvent,
  options: DispatchOutboxEffectOptions,
) => Effect.Effect<RecordDispatchOutcome, OutboxPersistenceError> = Effect.fn(
  "outbox.processClaimedEvent",
)(function (
  dao: OutboxDaoServiceType,
  consumer: OutboxConsumerServiceType,
  event: OutboxEvent,
  options: DispatchOutboxEffectOptions,
) {
  const retries: number = Math.max(
    0,
    Math.floor(options.inProcessConsumerRetries),
  );
  // The deadline is inside the retry, so it bounds an attempt rather than the
  // sequence of them: a consumer that hangs is given up on, and if the failure
  // is worth another try that try gets the whole bound again.
  const consume = Effect.suspend(() => consumer.consume(event)).pipe(
    Effect.timeoutFail({
      duration: options.consumerAttemptTimeoutMs,
      onTimeout: () =>
        new OutboxConsumerError({
          // Transient, so the event keeps its place on the retry ladder. A
          // consumer that overran says nothing about whether the work can
          // succeed, and the attempt budget is what eventually stops asking.
          classification: "transient",
          eventId: event.id,
          eventType: event.eventType,
          message:
            "The outbox consumer did not finish inside the time one invocation allows an attempt.",
        }),
    }),
    Effect.retry(transientConsumerSchedule(retries)),
  );

  return consume.pipe(
    Effect.matchEffect({
      onSuccess: () =>
        dao
          .markDispatched({ id: event.id })
          .pipe(Effect.as<RecordDispatchOutcome>("dispatched")),
      onFailure: (error) => persistConsumerFailure(dao, event, error, options),
    }),
  );
});

const persistConsumerFailure: (
  dao: OutboxDaoServiceType,
  event: OutboxEvent,
  error: OutboxConsumerError,
  options: DispatchOutboxEffectOptions,
) => Effect.Effect<RecordDispatchOutcome, OutboxPersistenceError> = Effect.fn(
  "outbox.persistConsumerFailure",
)(function (
  dao: OutboxDaoServiceType,
  event: OutboxEvent,
  error: OutboxConsumerError,
  options: DispatchOutboxEffectOptions,
) {
  if (error.classification === "transient") {
    const outcome = outboxFailureOutcome({
      attempts: event.attempts,
      maxAttempts: options.maxAttempts ?? DEFAULT_MAX_OUTBOX_ATTEMPTS,
      now: options.now,
    });
    if (outcome.kind === "retry") {
      return dao
        .markRetry({
          id: event.id,
          error: describeConsumerFailure(error),
          availableAt: outcome.availableAt,
        })
        .pipe(Effect.as<RecordDispatchOutcome>("retried"));
    }
  }

  return dao
    .markFailed({
      id: event.id,
      error: describeConsumerFailure(error),
      now: options.now,
    })
    .pipe(
      Effect.tap(() =>
        Effect.logError(
          `[outbox] giving up on ${event.eventType} (id=${event.id}, key=${event.idempotencyKey}) after ${String(event.attempts)} attempts: ${describeConsumerFailure(error)}`,
        ),
      ),
      Effect.as<RecordDispatchOutcome>("failed"),
    );
});

function transientConsumerSchedule(
  retries: number,
): Schedule.Schedule<number, OutboxConsumerError> {
  return Schedule.recurs(retries).pipe(
    Schedule.whileInput(
      (error: OutboxConsumerError) => error.classification === "transient",
    ),
  );
}

const MAX_STORED_ERROR_LENGTH = 500;

function describeConsumerFailure(error: OutboxConsumerError): string {
  const normalized: string =
    error.message.trim() === "" ? "The outbox consumer failed." : error.message;
  return normalized.length > MAX_STORED_ERROR_LENGTH
    ? `${normalized.slice(0, MAX_STORED_ERROR_LENGTH)}…`
    : normalized;
}
