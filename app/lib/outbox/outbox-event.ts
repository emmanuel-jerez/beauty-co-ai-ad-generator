import type { NewOutboxEvent } from "~/lib/db/db.types";
import {
  outboxEventInputSchema,
  type OutboxEventInput,
} from "~/schemas/outbox";

/**
 * The pure half of enqueueing: turn what a caller describes into the row the
 * database will accept, or fail with a message that names the field.
 *
 * Separated from the write for the same reason as `audit-event.ts` beside it —
 * the rules are then testable without a database, and the module that talks to
 * Postgres is queries and nothing else. Two of these rules have no CHECK
 * constraint behind them (the payload's size ceiling, and the key length the
 * unique index can hold), so this is the only place they are enforced, which is
 * exactly why it should not live inside a file nothing measures.
 */

/**
 * Validate and flatten one outbox event.
 *
 * Throws rather than returning a result union: a malformed event is a
 * programmer error, and the one *expected* alternative outcome — a key that has
 * already been enqueued — is reported by `enqueueOutboxEvent` instead, because
 * it is what a retried request is supposed to produce.
 */
export function outboxEventValues(input: OutboxEventInput): NewOutboxEvent {
  const parsed = outboxEventInputSchema.safeParse(input);
  if (!parsed.success) {
    const issues: string = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `Invalid outbox event — ${issues}. See app/schemas/outbox.ts for what an outbox row may contain.`,
    );
  }

  const { idempotencyKey, eventType, payload, availableAt } = parsed.data;

  return {
    idempotencyKey,
    eventType,
    payload,
    // Omitted rather than passed as undefined so the column keeps its `now()`
    // default; `exactOptionalPropertyTypes` makes the difference load-bearing.
    ...(availableAt === undefined ? {} : { availableAt }),
  };
}
