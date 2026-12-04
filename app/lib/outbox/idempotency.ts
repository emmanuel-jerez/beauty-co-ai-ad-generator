import {
  outboxIdempotencyKeySchema,
  OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH,
  type OutboxEventType,
  type OutboxIdempotencyKey,
} from "~/schemas/outbox";

/**
 * Building the key that makes an external effect happen at most once
 * (invariant 9).
 *
 * "Deterministic" is the whole requirement, and it is easy to lose: a key built
 * from a timestamp, a random value, or an object's iteration order is a
 * different key on the retry, which means a second workflow start or a second
 * provider call. So this takes an explicit, ordered list of parts and does
 * nothing to them that could vary between two runs.
 *
 * There is no hashing. A key that reads as `generation.run.requested:<uuid>` is
 * one a person can find in a log, a database, and a provider's dashboard at the
 * same time — which is what makes an idempotency key useful during an incident.
 * Hashing would buy a fixed length and cost that, and the length limit below is
 * cheaper.
 */

/**
 * What joins the parts. Chosen because it cannot appear inside a UUID, a
 * ULID, or any of the vendor identifiers this application handles, so the
 * rejection below is not a constraint anyone will trip over in practice.
 */
export const OUTBOX_IDEMPOTENCY_KEY_SEPARATOR = ":";

export interface OutboxIdempotencyKeyInput {
  /** The event type, which namespaces the key and is always its first part. */
  readonly eventType: OutboxEventType;
  /**
   * What makes this occurrence distinct: identifiers, a version number, an
   * attempt discriminator. **Order is part of the identity** — two callers
   * listing the same identifiers in different orders are describing two
   * different effects as far as this function is concerned, so keep the order
   * fixed at the call site rather than deriving it from an object's keys.
   */
  readonly parts: readonly string[];
}

/**
 * Compose a deterministic idempotency key, or throw explaining why the inputs
 * cannot make one.
 *
 * Parts containing the separator are rejected rather than escaped. Escaping
 * would work, but it makes two different part lists able to produce one key
 * unless the escaping is exactly right — and "exactly right" is not a property
 * anyone re-checks. Rejecting keeps the mapping from parts to key obviously
 * one-to-one.
 */
export function outboxIdempotencyKey(
  input: OutboxIdempotencyKeyInput,
): OutboxIdempotencyKey {
  const { eventType, parts } = input;

  if (parts.length === 0) {
    throw new Error(
      "An idempotency key needs at least one part beyond the event type; without one, every event of this type would collide.",
    );
  }

  const segments: string[] = [eventType, ...parts].map(
    (part: string, index: number) => {
      const trimmed: string = part.trim();
      if (trimmed === "") {
        throw new Error(
          `Idempotency key part ${index} is blank, so the key would not identify anything.`,
        );
      }
      if (trimmed.includes(OUTBOX_IDEMPOTENCY_KEY_SEPARATOR)) {
        throw new Error(
          `Idempotency key part ${index} ("${trimmed}") contains "${OUTBOX_IDEMPOTENCY_KEY_SEPARATOR}", which separates parts: two different part lists could then produce one key.`,
        );
      }
      return trimmed;
    },
  );

  const key: string = segments.join(OUTBOX_IDEMPOTENCY_KEY_SEPARATOR);
  const parsed = outboxIdempotencyKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new Error(
      `Idempotency key is ${key.length} characters, over the ${OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH}-character limit the unique index can hold. Identify the event by reference rather than by copying its contents into the key.`,
    );
  }
  return parsed.data;
}
