import {
  ASSET_PROCESSING_BATCH_SIZE,
  ASSET_PROCESSING_CONSUMER_ATTEMPT_TIMEOUT_MS,
  ASSET_PROCESSING_IN_PROCESS_CONSUMER_RETRIES,
} from "~/lib/processing/processing-policy";
import type { ScheduledOutboxWorkloadPolicy } from "~/lib/outbox/outbox.types";
import { ASSET_PROCESSING_REQUESTED_EVENT_TYPE } from "~/schemas/asset";

/**
 * The complete deployment budget for the asset-processing workload.
 *
 * One scheduled route owns one workload. A later consumer with different cost
 * characteristics must declare a separate policy and cron route instead of
 * joining this invocation and competing with sandbox processing.
 */
export const ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY = {
  dispatch: {
    eventTypes: [ASSET_PROCESSING_REQUESTED_EVENT_TYPE],
    claimLimit: ASSET_PROCESSING_BATCH_SIZE,
    concurrency: 1,
    consumerAttemptTimeoutMs: ASSET_PROCESSING_CONSUMER_ATTEMPT_TIMEOUT_MS,
    inProcessConsumerRetries: ASSET_PROCESSING_IN_PROCESS_CONSUMER_RETRIES,
  },
  cron: {
    maxDurationSeconds: 300,
    schedule: "*/15 * * * *",
  },
} satisfies ScheduledOutboxWorkloadPolicy;
