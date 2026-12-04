import type { ScheduledOutboxWorkloadPolicy } from "~/lib/outbox/outbox.types";
import { IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE } from "~/schemas/image-representation";

/**
 * OpenAI enrichment owns a distinct claim capacity from sandbox processing.
 * A one-minute schedule admits one new attempt per invocation so slow provider
 * calls may overlap without multiplying backlog throughput. The 120-second
 * attempt still fits under the 300-second route ceiling with persistence and
 * reconciliation margin. Provider retries remain durable outbox attempts,
 * never sleeps here.
 */
export const IMAGE_ENRICHMENT_OUTBOX_WORKLOAD_POLICY = {
  dispatch: {
    eventTypes: [IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE],
    claimLimit: 1,
    concurrency: 1,
    consumerAttemptTimeoutMs: 120_000,
    inProcessConsumerRetries: 0,
  },
  cron: {
    maxDurationSeconds: 300,
    schedule: "* * * * *",
  },
} satisfies ScheduledOutboxWorkloadPolicy;
