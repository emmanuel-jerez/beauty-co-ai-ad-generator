import * as Data from "effect/Data";

import type { OutboxEventId, OutboxEventType } from "~/schemas/outbox";

/** How an expected orchestration failure is allowed to influence retry state. */
export type OutboxFailureClassification =
  "transient" | "terminal" | "invariant";

export class OutboxClaimError extends Data.TaggedError("OutboxClaimError")<{
  readonly classification: OutboxFailureClassification;
  readonly operation: "claim-due" | "release-stalled";
  readonly message: string;
}> {}

export class OutboxConsumerError extends Data.TaggedError(
  "OutboxConsumerError",
)<{
  readonly classification: OutboxFailureClassification;
  readonly eventId: OutboxEventId;
  readonly eventType: OutboxEventType;
  readonly message: string;
}> {}

export class OutboxPersistenceError extends Data.TaggedError(
  "OutboxPersistenceError",
)<{
  readonly classification: OutboxFailureClassification;
  readonly operation: "mark-dispatched" | "mark-retry" | "mark-failed";
  readonly eventId: OutboxEventId;
  readonly message: string;
}> {}

export type OutboxOrchestrationError =
  OutboxClaimError | OutboxConsumerError | OutboxPersistenceError;
