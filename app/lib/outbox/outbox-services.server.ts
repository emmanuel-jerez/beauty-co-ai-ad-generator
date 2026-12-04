import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { OutboxEvent } from "~/lib/db/db.types";
import { classifyDatabaseFailure } from "~/lib/db/database-errors.server";
import type { OutboxEventId, OutboxEventType } from "~/schemas/outbox";

import {
  OutboxClaimError,
  OutboxPersistenceError,
} from "./outbox-errors.server";
import type {
  OutboxConsumer,
  OutboxClaimInput,
  OutboxDao,
  StalledClaimSummary,
} from "./outbox.types";

export interface OutboxDaoService {
  readonly claimDueEvents: (
    input: OutboxClaimInput,
  ) => Effect.Effect<ReadonlyArray<OutboxEvent>, OutboxClaimError>;
  readonly markDispatched: (input: {
    readonly id: OutboxEventId;
  }) => Effect.Effect<void, OutboxPersistenceError>;
  readonly markRetry: (input: {
    readonly id: OutboxEventId;
    readonly error: string;
    readonly availableAt: Date;
  }) => Effect.Effect<void, OutboxPersistenceError>;
  readonly markFailed: (input: {
    readonly id: OutboxEventId;
    readonly error: string;
    readonly now: Date;
  }) => Effect.Effect<void, OutboxPersistenceError>;
  readonly releaseStalledClaims: (input: {
    readonly eventTypes: ReadonlyArray<OutboxEventType>;
    readonly claimedBefore: Date;
    readonly maxAttempts: number;
    readonly now: Date;
  }) => Effect.Effect<StalledClaimSummary, OutboxClaimError>;
}

export interface OutboxConsumerService {
  readonly consume: OutboxConsumer;
}

export const OutboxDaoService =
  Context.GenericTag<OutboxDaoService>("@beautyco/outbox/dao");

export const OutboxConsumerService = Context.GenericTag<OutboxConsumerService>(
  "@beautyco/outbox/consumer",
);

/** Bind the existing database gateway to the Effect service contract. */
export function outboxDaoLayer(dao: OutboxDao): Layer.Layer<OutboxDaoService> {
  const claimDueEvents: OutboxDaoService["claimDueEvents"] = Effect.fn(
    "outbox.dao.claimDueEvents",
  )((input) =>
    adapterEffect(
      () => dao.claimDueEvents(input),
      (error) => {
        if (error instanceof OutboxClaimError) return error;
        const classification = classifyDatabaseFailure(error);
        return classification === undefined
          ? undefined
          : new OutboxClaimError({
              classification,
              operation: "claim-due",
              message: "The outbox could not claim due events.",
            });
      },
    ),
  );
  const markDispatched: OutboxDaoService["markDispatched"] = Effect.fn(
    "outbox.dao.markDispatched",
  )((input) =>
    persistenceEffect(
      () => dao.markDispatched(input),
      "mark-dispatched",
      input.id,
    ),
  );
  const markRetry: OutboxDaoService["markRetry"] = Effect.fn(
    "outbox.dao.markRetry",
  )((input) =>
    persistenceEffect(() => dao.markRetry(input), "mark-retry", input.id),
  );
  const markFailed: OutboxDaoService["markFailed"] = Effect.fn(
    "outbox.dao.markFailed",
  )((input) =>
    persistenceEffect(() => dao.markFailed(input), "mark-failed", input.id),
  );
  const releaseStalledClaims: OutboxDaoService["releaseStalledClaims"] =
    Effect.fn("outbox.dao.releaseStalledClaims")((input) =>
      adapterEffect(
        () => dao.releaseStalledClaims(input),
        (error) => {
          if (error instanceof OutboxClaimError) return error;
          const classification = classifyDatabaseFailure(error);
          return classification === undefined
            ? undefined
            : new OutboxClaimError({
                classification,
                operation: "release-stalled",
                message: "The outbox could not reconcile abandoned claims.",
              });
        },
      ),
    );

  return Layer.succeed(OutboxDaoService, {
    claimDueEvents,
    markDispatched,
    markRetry,
    markFailed,
    releaseStalledClaims,
  });
}

/** Supply either the live consumer or a deterministic test consumer. */
export function outboxConsumerLayer(
  consumer: OutboxConsumer,
): Layer.Layer<OutboxConsumerService> {
  const consume: OutboxConsumer = Effect.fn("outbox.consumer.consume")(
    consumer,
  );
  return Layer.succeed(OutboxConsumerService, { consume });
}

export function outboxServicesLayer(
  dao: OutboxDao,
  consumer: OutboxConsumer,
): Layer.Layer<OutboxDaoService | OutboxConsumerService> {
  return Layer.merge(outboxDaoLayer(dao), outboxConsumerLayer(consumer));
}

const persistenceEffect: (
  operation: () => Promise<void>,
  name: OutboxPersistenceError["operation"],
  eventId: OutboxEventId,
) => Effect.Effect<void, OutboxPersistenceError> = Effect.fn(
  "outbox.dao.persistenceEffect",
)(function (
  operation: () => Promise<void>,
  name: OutboxPersistenceError["operation"],
  eventId: OutboxEventId,
) {
  return adapterEffect(operation, (error) => {
    if (error instanceof OutboxPersistenceError) return error;
    const classification = classifyDatabaseFailure(error);
    return classification === undefined
      ? undefined
      : new OutboxPersistenceError({
          classification,
          operation: name,
          eventId,
          message: "The outbox could not persist an event outcome.",
        });
  });
});

type AdapterFailure<E> =
  | { readonly _tag: "Expected"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown };

/**
 * Unknown adapter rejections are defects, never candidates for retry state.
 *
 * Every operation this adapter wraps is a database call, and none of them takes
 * the signal `Effect.tryPromise` offers. That is two reasons agreeing rather
 * than an omission. The pinned driver has nowhere to put one:
 * `@neondatabase/serverless` accepts no `AbortSignal` on a query and neither
 * does Drizzle's neon-serverless session, so there is no seam to thread. And
 * every write below is a step of the claim protocol — taking a row, marking it
 * dispatched, handing it back — where an interrupted write is precisely the
 * state that makes one event get delivered twice. `OUTBOX_CLAIM_TIMEOUT_MS` is
 * what recovers an invocation the platform killed mid-protocol; cancelling the
 * write would only make that state easier to reach.
 *
 * The Blob seams under `app/lib/storage/` and `app/lib/processing/` do thread
 * it, because those SDKs support cancellation and nothing about a half-read
 * object is a durable state.
 */
const adapterEffect: <A, E>(
  operation: () => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) => Effect.Effect<A, E> = Effect.fn("outbox.dao.adapterEffect")(function <
  A,
  E,
>(
  operation: () => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) {
  return Effect.tryPromise({
    try: operation,
    catch: (error): AdapterFailure<E> => {
      const expected = classify(error);
      return expected === undefined
        ? { _tag: "Defect", defect: error }
        : { _tag: "Expected", error: expected };
    },
  }).pipe(
    Effect.catchAll((failure) =>
      failure._tag === "Expected"
        ? Effect.fail(failure.error)
        : Effect.die(failure.defect),
    ),
  );
});
