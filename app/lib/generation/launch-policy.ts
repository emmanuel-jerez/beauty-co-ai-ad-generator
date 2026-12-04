import type {
  OutboxWorkloadPolicy,
  ScheduledOutboxWorkloadPolicy,
} from "~/lib/outbox/outbox.types";
import {
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
} from "~/schemas/generation";

/**
 * Ten launches run in two waves of five. One 15-second attempt per event caps
 * the consumer work at 30 seconds, leaving the other half of the route budget
 * for claim reconciliation and durable dispatch/retry/failure persistence.
 * Another delivery attempt belongs to the next durable outbox sweep, never to
 * an in-process retry that can be killed before it records an outcome.
 */
export const GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY = {
  dispatch: {
    eventTypes: [
      GENERATION_RUN_REQUESTED_EVENT_TYPE,
      GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
    ],
    claimLimit: 10,
    concurrency: 5,
    consumerAttemptTimeoutMs: 15_000,
    inProcessConsumerRetries: 0,
  },
  cron: { maxDurationSeconds: 60, schedule: "* * * * *" },
} satisfies ScheduledOutboxWorkloadPolicy;

/**
 * The generation request's best-effort fast path.
 *
 * One committed request claims one launch-lane event. Concurrent requests
 * still divide the queue through its `SKIP LOCKED` claim, while the scheduled
 * route remains the durable reconciler and retry lane, so this envelope stays
 * a single attempt that an interrupted request function can strand for at
 * most one claim timeout.
 */
export const IMMEDIATE_GENERATION_LAUNCH_POLICY = {
  dispatch: {
    eventTypes: [
      GENERATION_RUN_REQUESTED_EVENT_TYPE,
      GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
    ],
    claimLimit: 1,
    concurrency: 1,
    consumerAttemptTimeoutMs: 15_000,
    inProcessConsumerRetries: 0,
  },
} satisfies { readonly dispatch: OutboxWorkloadPolicy };
