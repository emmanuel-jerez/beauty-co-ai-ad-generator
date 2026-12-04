import type { ScheduledOutboxWorkloadPolicy } from "~/lib/outbox/outbox.types";
import { ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE } from "~/schemas/asset";

export const RETRIEVAL_PROJECTION_OUTBOX_WORKLOAD_POLICY = {
  dispatch: {
    eventTypes: [ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE],
    claimLimit: 1,
    concurrency: 1,
    consumerAttemptTimeoutMs: 90_000,
    inProcessConsumerRetries: 0,
  },
  cron: {
    maxDurationSeconds: 300,
    schedule: "*/5 * * * *",
  },
} satisfies ScheduledOutboxWorkloadPolicy;
