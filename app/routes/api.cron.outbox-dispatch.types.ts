import type { OutboxSweepSummary } from "~/lib/outbox/outbox.types";

/**
 * What the outbox sweep reports back. API routes in this repository answer with
 * `{ success, data?, error? }` (see rules/api-routes.md), so a caller — a
 * person reading a cron invocation log, most often — can tell an authorization
 * failure from an empty queue without parsing prose.
 */
export interface OutboxDispatchCronSuccess {
  success: true;
  data: OutboxSweepSummary;
}

export interface OutboxDispatchCronFailure {
  success: false;
  error: string;
}

export type OutboxDispatchCronResponse =
  OutboxDispatchCronSuccess | OutboxDispatchCronFailure;
