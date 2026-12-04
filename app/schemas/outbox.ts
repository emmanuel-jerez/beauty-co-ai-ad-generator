import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe the transactional outbox: the row a business
// write commits alongside itself so that no external effect can be lost between
// a database commit and the work it was supposed to trigger (invariant 9).
//
// Every schema below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`, and `app/lib/outbox/outbox.db.test.ts` drives the
// pairing against a real Postgres.

/**
 * Where a row is in its life, and the whole of it.
 *
 * - `pending` — committed, not yet claimed. The only state a dispatcher claims
 *   from, and the state a retry returns to.
 * - `dispatching` — claimed by exactly one dispatcher. A row that stays here is
 *   a crashed dispatcher, which the reconciliation sweep releases.
 * - `dispatched` — the consumer accepted it. Terminal, and the reason
 *   `dispatched_at` is NOT NULL exactly here.
 * - `failed` — attempts ran out. Terminal, and never retried automatically: a
 *   row that failed its budget needs a human to read `last_error` and decide,
 *   because a permanent failure retried forever is a permanent failure nobody
 *   is told about.
 *
 * This list is the source of truth for `outbox_events_status_check`; SQL cannot
 * import it, so the parity is asserted in the database suite instead.
 */
export const outboxEventStatusSchema = z.enum([
  "pending",
  "dispatching",
  "dispatched",
  "failed",
]);

export type OutboxEventStatus = z.infer<typeof outboxEventStatusSchema>;

export const OUTBOX_EVENT_STATUSES: readonly OutboxEventStatus[] =
  outboxEventStatusSchema.options;

/** The two states no dispatcher will touch again. */
export const TERMINAL_OUTBOX_EVENT_STATUSES: readonly OutboxEventStatus[] = [
  "dispatched",
  "failed",
];

/** The database identity of one durable event. */
export const outboxEventIdSchema = z.uuid().brand<"OutboxEventId">();

export type OutboxEventId = z.infer<typeof outboxEventIdSchema>;

/**
 * What kind of work the row represents, as a dotted namespace:
 * `generation.run.requested`, `asset.processing.requested`.
 *
 * A format rather than an enumeration, for the same reason as an audit action:
 * the vocabulary grows every phase, and a new event type must not be a schema
 * migration. Consumers dispatch on this string, so the format also keeps it
 * matchable — one spelling, lowercase, always namespaced.
 */
const OUTBOX_EVENT_TYPE_SHAPE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/u;

export const outboxEventTypeSchema = z
  .string()
  .trim()
  .regex(OUTBOX_EVENT_TYPE_SHAPE, {
    error:
      "must be a dotted lowercase event type, for example generation.run.requested",
  })
  .brand<"OutboxEventType">();

export type OutboxEventType = z.infer<typeof outboxEventTypeSchema>;

/**
 * How long an idempotency key may be.
 *
 * Long enough for a namespaced type plus a UUID or two; short enough that the
 * unique index over it stays inside Postgres's ~2700-byte B-tree entry limit,
 * where an over-long key would fail at INSERT time rather than at review time.
 */
export const OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH = 512;

/**
 * The key that makes an effect happen at most once.
 *
 * Deterministic by construction — see `app/lib/outbox/idempotency.ts`, which is
 * the only thing that should build one — so a retried request recomputes the
 * same key and collides with the row it already wrote instead of enqueueing a
 * second copy. That collision is the guarantee; this schema only keeps the key
 * itself storable and comparable.
 */
export const outboxIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty idempotency key" })
  .max(OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH, {
    error: `must be at most ${OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH} characters so the unique index can hold it`,
  })
  .brand<"OutboxIdempotencyKey">();

export type OutboxIdempotencyKey = z.infer<typeof outboxIdempotencyKeySchema>;

/**
 * How large one row's payload may be, serialized.
 *
 * An outbox payload is an instruction, not a document. The thing being acted on
 * lives in its own table and is referenced by id; copying it here would make
 * every retry re-deliver a stale snapshot of it.
 */
export const OUTBOX_PAYLOAD_MAX_BYTES = 16_384;

export const outboxPayloadSchema = z.record(z.string(), z.unknown()).refine(
  // `TextEncoder`, not `Buffer`: this directory is the shared home for schemas
  // (invariant 14 in docs/AGENTS.md), so anything here has to run in a browser
  // as well as on the server.
  (value: Record<string, unknown>) =>
    new TextEncoder().encode(JSON.stringify(value) ?? "").length <=
    OUTBOX_PAYLOAD_MAX_BYTES,
  {
    error: `must serialize to at most ${OUTBOX_PAYLOAD_MAX_BYTES} bytes: an outbox payload references what to act on rather than copying it`,
  },
);

export type OutboxPayload = z.infer<typeof outboxPayloadSchema>;

/** One complete outbox row, as a caller enqueues it. */
export const outboxEventInputSchema = z.object({
  idempotencyKey: outboxIdempotencyKeySchema,
  eventType: outboxEventTypeSchema,
  payload: outboxPayloadSchema.default({}),
  /**
   * When the row first becomes claimable. Defaults to "immediately" at the
   * database, and exists so a caller can schedule work — a reminder, a delayed
   * retry — without a second mechanism.
   */
  availableAt: z.date().optional(),
});

export type ParsedOutboxEvent = z.infer<typeof outboxEventInputSchema>;
export type OutboxEventInput = Omit<
  z.input<typeof outboxEventInputSchema>,
  "idempotencyKey" | "eventType"
> &
  Pick<ParsedOutboxEvent, "idempotencyKey" | "eventType">;
