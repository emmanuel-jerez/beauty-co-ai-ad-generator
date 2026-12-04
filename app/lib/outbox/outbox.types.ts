import type * as Effect from "effect/Effect";

import type { OutboxEvent } from "~/lib/db/db.types";
import type {
  OutboxEventId,
  OutboxEventType,
  OutboxIdempotencyKey,
} from "~/schemas/outbox";

import type { OutboxConsumerError } from "./outbox-errors.server";

/**
 * What enqueueing produced.
 *
 * A union rather than a thrown error, because `duplicate` is an expected
 * outcome and not a fault: it is precisely what a retried request is supposed
 * to produce. A caller that wants to know whether it was the one that
 * enqueued — to decide whether to start the work now or leave it to whoever
 * did — reads the discriminant; a caller that only needs the effect to happen
 * at most once can ignore it entirely.
 */
export type EnqueueOutboxEventResult =
  | { readonly status: "enqueued"; readonly event: OutboxEvent }
  | {
      readonly status: "duplicate";
      readonly idempotencyKey: OutboxIdempotencyKey;
    };

/**
 * Everything the dispatcher needs from the database, and nothing else.
 *
 * The indirection earns its keep in one specific way: the dispatch loop's real
 * logic is what happens when a consumer throws, when a budget runs out, and
 * when one event fails while its neighbours succeed. Against this interface all
 * of that is a unit test; against a live client it would need a database and a
 * consumer that can be made to fail on command. The concurrency guarantees —
 * the ones a fake cannot vouch for — get a real database instead, in
 * `outbox.db.test.ts`.
 */
export interface OutboxDao {
  /**
   * Take exclusive ownership of up to `limit` due events, marking them
   * `dispatching` and consuming one attempt each.
   *
   * The implementation claims with `SELECT … FOR UPDATE SKIP LOCKED`, so two
   * dispatchers running at once divide the backlog instead of both taking the
   * same row. An attempt is consumed at claim time rather than at failure time
   * so that a dispatcher which dies mid-flight still costs the event something;
   * otherwise an event that crashes its worker is retried forever.
   */
  claimDueEvents(input: OutboxClaimInput): Promise<OutboxEvent[]>;

  /** Record that a consumer accepted the event. Terminal. */
  markDispatched(input: { readonly id: OutboxEventId }): Promise<void>;

  /** Return the event to the queue, claimable again at `availableAt`. */
  markRetry(input: {
    readonly id: OutboxEventId;
    readonly error: string;
    readonly availableAt: Date;
  }): Promise<void>;

  /** Give up on the event, keeping the reason. Terminal. */
  markFailed(input: {
    readonly id: OutboxEventId;
    readonly error: string;
    readonly now: Date;
  }): Promise<void>;

  /**
   * Deal with events left `dispatching` by a process that never reported back:
   * requeue the ones with attempts to spare, fail the rest.
   */
  releaseStalledClaims(input: {
    /** Only reconcile claims owned by this scheduled workload. */
    readonly eventTypes: ReadonlyArray<OutboxEventType>;
    readonly claimedBefore: Date;
    readonly maxAttempts: number;
    readonly now: Date;
  }): Promise<StalledClaimSummary>;
}

export interface OutboxClaimInput {
  /** Only types the running deployment has a compatible consumer for. */
  readonly eventTypes: ReadonlyArray<OutboxEventType>;
  readonly limit: number;
}

export interface StalledClaimSummary {
  readonly requeued: number;
  readonly failed: number;
}

/**
 * What actually performs the effect an event describes.
 *
 * Throwing means "not delivered" and costs the event an attempt; returning
 * means the effect happened and the row is done. A consumer must therefore be
 * safe to call more than once for the same event: the outbox guarantees the row
 * is claimed by one dispatcher at a time, not that a claim which died after the
 * effect but before the acknowledgement is never replayed. That is why every
 * event carries an idempotency key for the consumer to pass downstream.
 */
export type OutboxConsumer = (
  event: OutboxEvent,
) => Effect.Effect<void, OutboxConsumerError>;

/**
 * The complete in-process budget for one class of outbox work.
 *
 * A non-empty type tuple makes an unfiltered claim impossible through the
 * dispatcher API. Different cost classes get different scheduled routes, so a
 * slow workload cannot consume another one's claim capacity or runtime budget.
 */
export interface OutboxWorkloadPolicy {
  readonly eventTypes: readonly [OutboxEventType, ...OutboxEventType[]];
  readonly claimLimit: number;
  readonly concurrency: number;
  readonly consumerAttemptTimeoutMs: number;
  readonly inProcessConsumerRetries: number;
}

export interface OutboxWorkload extends OutboxWorkloadPolicy {
  readonly consumer: OutboxConsumer;
}

/** One workload's in-process dispatch budget plus its platform invocation. */
export interface ScheduledOutboxWorkloadPolicy {
  readonly dispatch: OutboxWorkloadPolicy;
  readonly cron: {
    readonly maxDurationSeconds: number;
    readonly schedule: string;
  };
}

export interface OutboxDispatchSummary {
  readonly claimed: number;
  readonly dispatched: number;
  readonly retried: number;
  readonly failed: number;
}

export interface OutboxSweepSummary {
  readonly reconciled: StalledClaimSummary;
  readonly dispatch: OutboxDispatchSummary;
}
