import type { OutboxWorkloadPolicy } from "~/lib/outbox/outbox.types";
import {
  ASSET_PROCESSING_CONSUMER_ATTEMPT_TIMEOUT_MS,
  ASSET_PROCESSING_IN_PROCESS_CONSUMER_RETRIES,
} from "~/lib/processing/processing-policy";
import { ASSET_PROCESSING_REQUESTED_EVENT_TYPE } from "~/schemas/asset";

/**
 * The upload callback's best-effort fast path.
 *
 * One callback claims one event. Concurrent callbacks still divide the queue
 * through its `SKIP LOCKED` claim, while the scheduled route remains the
 * durable reconciler for a background continuation the platform interrupts.
 */
export const IMMEDIATE_ASSET_PROCESSING_POLICY = {
  dispatch: {
    eventTypes: [ASSET_PROCESSING_REQUESTED_EVENT_TYPE],
    claimLimit: 1,
    concurrency: 1,
    consumerAttemptTimeoutMs: ASSET_PROCESSING_CONSUMER_ATTEMPT_TIMEOUT_MS,
    inProcessConsumerRetries: ASSET_PROCESSING_IN_PROCESS_CONSUMER_RETRIES,
  },
  maxDurationSeconds: 300,
} satisfies {
  readonly dispatch: OutboxWorkloadPolicy;
  readonly maxDurationSeconds: number;
};
