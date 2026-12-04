import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";

import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type { OutboxEvent } from "~/lib/db/db.types";
import { outboxEvents } from "~/lib/db/schema";
import type { OutboxEventInput } from "~/schemas/outbox";
import type { OutboxEventId } from "~/schemas/outbox";

import { outboxEventValues } from "./outbox-event";
import type {
  EnqueueOutboxEventResult,
  OutboxDao,
  StalledClaimSummary,
} from "./outbox.types";

/**
 * The database half of the transactional outbox (invariant 9).
 *
 * Two things live here: the write a business operation makes alongside itself,
 * and the queue operations a dispatcher performs on those rows. They share a
 * file because they share the one table and the invariants that make it work,
 * and because reading them together is the only way to see that the queue never
 * moves a row into a state the enqueue side did not anticipate.
 */

/**
 * Commit an outbox event as part of the caller's transaction.
 *
 * The parameter type is the enforcement, not the documentation: this takes a
 * `DatabaseTransaction`, which only exists inside `db.transaction(...)`, so
 * passing the pool is a type error rather than a silently non-atomic write.
 * That is invariant 9 made structural — a business write and the effect it owes
 * commit together or neither does.
 *
 * ```ts
 * await db.transaction(async (tx) => {
 *   const run = await createGenerationRun(tx, input);
 *   await enqueueOutboxEvent(tx, {
 *     idempotencyKey: outboxIdempotencyKey({
 *       eventType: "generation.run.requested",
 *       parts: [run.id],
 *     }),
 *     eventType: "generation.run.requested",
 *     payload: { generationRunId: run.id },
 *   });
 * });
 * ```
 *
 * A repeated idempotency key is reported, not raised. `uq_outbox_events_
 * idempotency_key` is what makes the effect happen at most once no matter how
 * many requests race; turning that into an exception would abort the caller's
 * transaction and roll back a business write that was, in fact, fine.
 */
export async function enqueueOutboxEvent(
  tx: DatabaseTransaction,
  input: OutboxEventInput,
): Promise<EnqueueOutboxEventResult> {
  const values = outboxEventValues(input);

  const rows = await tx
    .insert(outboxEvents)
    .values(values)
    .onConflictDoNothing({ target: outboxEvents.idempotencyKey })
    .returning();

  const row: OutboxEvent | undefined = rows[0];
  return row === undefined
    ? { status: "duplicate", idempotencyKey: values.idempotencyKey }
    : { status: "enqueued", event: row };
}

/** Why a row the reconciliation sweep touched was moved. */
const ABANDONED_CLAIM_ERROR =
  "The dispatcher that claimed this event never reported an outcome.";

export interface OutboxTerminalFailureProjection {
  readonly event: OutboxEvent;
  readonly error: string;
  readonly now: Date;
}

export type OutboxTerminalFailureProjector = (
  tx: DatabaseTransaction,
  input: OutboxTerminalFailureProjection,
) => Promise<void>;

export interface CreateOutboxDaoOptions {
  readonly projectTerminalFailure?: OutboxTerminalFailureProjector;
}

export function createOutboxDao(
  db: Database,
  options: CreateOutboxDaoOptions = {},
): OutboxDao {
  return {
    async claimDueEvents({ eventTypes, limit }) {
      const claimLimit: number = Math.max(0, Math.floor(limit));
      if (eventTypes.length === 0 || claimLimit === 0) return [];

      // `FOR UPDATE SKIP LOCKED` makes two dispatchers divide the backlog
      // rather than fight over it: rows another transaction already holds are
      // stepped over instead of waited on. Materializing the bounded IDs before
      // the UPDATE also makes the workload's claim limit exact; leaving LIMIT
      // inside an UPDATE subquery allowed the transaction-capable driver to
      // return more rows when independent event-type claims raced. The type
      // filter is the rolling-deployment boundary: a producer may enqueue work
      // before every revision knows its consumer, and an older revision leaves
      // that work pending without spending an attempt.
      const claimed = await db.transaction(async (tx) => {
        const due = await tx
          .select({ id: outboxEvents.id })
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.status, "pending"),
              lte(outboxEvents.availableAt, sql`now()`),
              inArray(outboxEvents.eventType, [...eventTypes]),
            ),
          )
          .orderBy(
            asc(outboxEvents.availableAt),
            asc(outboxEvents.createdAt),
            asc(outboxEvents.id),
          )
          .limit(claimLimit)
          .for("update", { skipLocked: true });
        if (due.length === 0) return [];

        return tx
          .update(outboxEvents)
          .set({
            status: "dispatching",
            claimedAt: sql`now()`,
            // Consumed at claim time, not at failure time: a dispatcher that
            // dies mid-flight has to cost the event something, or an event that
            // crashes its worker is retried until someone notices.
            attempts: sql`${outboxEvents.attempts} + 1`,
          })
          .where(
            inArray(
              outboxEvents.id,
              due.map((event) => event.id),
            ),
          )
          .returning();
      });

      // PostgreSQL does not promise UPDATE ... RETURNING order. Preserve the
      // queue order explicitly before a serial workload starts consuming.
      return claimed.sort(compareClaimOrder);
    },

    async markDispatched({ id }) {
      await db
        .update(outboxEvents)
        .set({
          status: "dispatched",
          dispatchedAt: sql`now()`,
          lastError: null,
        })
        .where(claimedBy(id));
    },

    async markRetry({ id, error, availableAt }) {
      await db
        .update(outboxEvents)
        .set({ status: "pending", availableAt, lastError: error })
        .where(claimedBy(id));
    },

    async markFailed({ id, error, now }) {
      await db.transaction(async (tx) => {
        const failed = await tx
          .update(outboxEvents)
          .set({ status: "failed", lastError: error })
          .where(claimedBy(id))
          .returning();
        await projectTerminalFailures(tx, options, failed, error, now);
      });
    },

    async releaseStalledClaims({
      eventTypes,
      claimedBefore,
      maxAttempts,
      now,
    }) {
      if (eventTypes.length === 0) return { requeued: 0, failed: 0 };

      const stalled = and(
        eq(outboxEvents.status, "dispatching"),
        lt(outboxEvents.claimedAt, claimedBefore),
        // Reconciliation is part of the workload claim lifecycle. Keeping the
        // same eligibility boundary prevents one scheduled route — or one
        // database test — from requeueing or failing another workload's row.
        inArray(outboxEvents.eventType, [...eventTypes]),
      );

      // Out of budget first, so the requeue below cannot hand a poisoned event
      // back to the queue it has already failed five times.
      return db.transaction(async (tx) => {
        const failed = await tx
          .update(outboxEvents)
          .set({ status: "failed", lastError: ABANDONED_CLAIM_ERROR })
          .where(and(stalled, sql`${outboxEvents.attempts} >= ${maxAttempts}`))
          .returning();
        await projectTerminalFailures(
          tx,
          options,
          failed,
          ABANDONED_CLAIM_ERROR,
          now,
        );

        const requeued = await tx
          .update(outboxEvents)
          .set({
            status: "pending",
            availableAt: sql`now()`,
            lastError: ABANDONED_CLAIM_ERROR,
          })
          .where(stalled)
          .returning({ id: outboxEvents.id });

        const summary: StalledClaimSummary = {
          requeued: requeued.length,
          failed: failed.length,
        };
        return summary;
      });
    },
  };
}

async function projectTerminalFailures(
  tx: DatabaseTransaction,
  options: CreateOutboxDaoOptions,
  events: readonly OutboxEvent[],
  error: string,
  now: Date,
): Promise<void> {
  if (options.projectTerminalFailure === undefined) return;
  for (const event of events) {
    await options.projectTerminalFailure(tx, { event, error, now });
  }
}

function compareClaimOrder(left: OutboxEvent, right: OutboxEvent): number {
  const availableAt: number =
    left.availableAt.getTime() - right.availableAt.getTime();
  if (availableAt !== 0) return availableAt;

  const createdAt: number =
    left.createdAt.getTime() - right.createdAt.getTime();
  return createdAt === 0 ? left.id.localeCompare(right.id) : createdAt;
}

/**
 * Only the dispatcher currently holding the claim may report an outcome.
 *
 * Without this, a sweep that hung long enough for the reconciliation to take
 * its rows back could still overwrite the state a later sweep established. It
 * is not a full claim token — two dispatchers cannot be told apart, only
 * "claimed" from "not claimed any more" — and it does not need to be: the claim
 * timeout is an order of magnitude longer than the cron route's own deadline,
 * so a live dispatcher losing its rows is not a reachable state. A claim token
 * is where to go if that ever stops being true.
 */
function claimedBy(id: OutboxEventId): ReturnType<typeof and> {
  return and(eq(outboxEvents.id, id), eq(outboxEvents.status, "dispatching"));
}
