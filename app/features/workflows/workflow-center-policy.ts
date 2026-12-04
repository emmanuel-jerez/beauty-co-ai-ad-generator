import { z } from "zod";

import { isAdDeliverableKind } from "~/features/ad-deliverables/ad-deliverable-copy";
import {
  decideAdRetry,
  type AdRetryDecision,
} from "~/features/ad-deliverables/ad-retry-policy";
import {
  decideTextDeliverableRetry,
  type TextDeliverableRetryDecision,
} from "~/features/text-deliverables/retry-policy";
import { ACTIVE_RUN_STATUSES } from "~/features/text-deliverables/run-page";
import type { GenerationDeliverableKind } from "~/schemas/generation";

/**
 * The pure policy behind the Workflow Center (product brief §6.5, §19.1): which
 * lifecycle states a filter names, when a run counts as "retrying", and which
 * feature-owned retry policy decides a run's retry eligibility. Nothing here
 * reads the database or the request; the server module feeds it persisted
 * facts and the page renders its answers.
 */
export const workflowCenterFilterSchema = z.enum([
  "all",
  "active",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "retrying",
]);

export type WorkflowCenterFilter = z.infer<typeof workflowCenterFilterSchema>;

export const WORKFLOW_CENTER_FILTERS: readonly WorkflowCenterFilter[] =
  workflowCenterFilterSchema.options;

/** The query-string parameter the Workflow Center reads its filter from. */
export const WORKFLOW_CENTER_FILTER_PARAM = "status";

export const WORKFLOW_CENTER_FILTER_LABELS: Readonly<
  Record<WorkflowCenterFilter, string>
> = {
  all: "All",
  active: "Active",
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  retrying: "Retrying",
};

/** The two feature retry policies answer with the same shape by design. */
export type WorkflowCenterRetryDecision =
  TextDeliverableRetryDecision | AdRetryDecision;

/**
 * One run as the Workflow Center lists it: durable lifecycle facts, concise
 * progress counts, safe provenance, retry lineage, and the retry decision.
 * Every value is persisted truth or derived from it; nothing comes from the
 * provider or the browser.
 */
export interface WorkflowCenterRow {
  readonly id: string;
  readonly deliverableKind: GenerationDeliverableKind;
  readonly status: string;
  /** An authored-safe classification key, never a provider message. */
  readonly failureCode: string | null;
  readonly createdAt: Date;
  readonly terminalAt: Date | null;
  readonly attemptCount: number;
  readonly acceptedAttemptCount: number;
  readonly latestAttemptStatus: string | null;
  /** Immutable output versions this run persisted, published or not. */
  readonly versionCount: number;
  readonly sourceCount: number;
  /** The earliest expiry among this run's temporary versions. */
  readonly temporaryUntil: Date | null;
  /** The terminal run this one was retried from, when it is a fresh retry. */
  readonly retriedFromWorkflowId: string | null;
  /** Fresh runs this one has been retried as, oldest first. */
  readonly retriedByWorkflowIds: readonly string[];
  /** A failed or cancelled run whose latest retry is still active. */
  readonly retrying: boolean;
  readonly retry: WorkflowCenterRetryDecision;
}

export function isActiveWorkflowStatus(status: string): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

export function isUnsuccessfulTerminalStatus(status: string): boolean {
  return status === "failed" || status === "cancelled";
}

/**
 * "Retrying" is a fact about a terminal run, not a seventh lifecycle status:
 * the launch state machine never reopens a failed or cancelled run, so a
 * retry is a fresh committed run linked by audit lineage (DISC-P3-17). The
 * original run is retrying while any of its retries is still active.
 */
export function isRetryingWorkflow(
  status: string,
  successorStatuses: readonly string[],
): boolean {
  return (
    isUnsuccessfulTerminalStatus(status) &&
    successorStatuses.some((one) => isActiveWorkflowStatus(one))
  );
}

export function matchesWorkflowCenterFilter(
  row: Pick<WorkflowCenterRow, "status" | "retrying">,
  filter: WorkflowCenterFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "active":
      return isActiveWorkflowStatus(row.status);
    case "retrying":
      return row.retrying;
    case "queued":
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
      return row.status === filter;
  }
}

export function filterWorkflowCenterRows<
  Row extends Pick<WorkflowCenterRow, "status" | "retrying">,
>(rows: readonly Row[], filter: WorkflowCenterFilter): Row[] {
  return rows.filter((row) => matchesWorkflowCenterFilter(row, filter));
}

export function countWorkflowCenterRows(
  rows: readonly Pick<WorkflowCenterRow, "status" | "retrying">[],
): Readonly<Record<WorkflowCenterFilter, number>> {
  const counts: Record<WorkflowCenterFilter, number> = {
    all: 0,
    active: 0,
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    retrying: 0,
  };
  for (const row of rows) {
    for (const filter of WORKFLOW_CENTER_FILTERS) {
      if (matchesWorkflowCenterFilter(row, filter)) counts[filter] += 1;
    }
  }
  return counts;
}

/**
 * Read the filter a request asked for. Absent means everything; a value
 * outside the vocabulary is a bad request rather than a silent fallback, so a
 * mistyped link cannot look like an empty Workflow Center.
 */
export function readWorkflowCenterFilter(
  params: URLSearchParams,
): WorkflowCenterFilter {
  const raw = params.get(WORKFLOW_CENTER_FILTER_PARAM);
  if (raw === null) return "all";
  const parsed = workflowCenterFilterSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Response("Unknown workflow filter.", {
      status: 400,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  return parsed.data;
}

/** The Workflow Center path that shows one filter. */
export function workflowCenterPath(filter: WorkflowCenterFilter): string {
  return filter === "all"
    ? "/workflows"
    : `/workflows?${WORKFLOW_CENTER_FILTER_PARAM}=${filter}`;
}

/**
 * The retry decision the run's own feature owns. The Workflow Center adds no
 * policy of its own: the same terminal-only, brief-valid, no-consumed-upload
 * rules that the run pages apply decide here, so the two surfaces can never
 * disagree about whether a run may be retried.
 */
export function decideWorkflowCenterRetry(
  kind: GenerationDeliverableKind,
  workflow: {
    readonly status: string;
    readonly deliverableKind: string;
    readonly briefContext: unknown;
  },
  sources: readonly { readonly kind: string }[],
): WorkflowCenterRetryDecision {
  return isAdDeliverableKind(kind)
    ? decideAdRetry(kind, workflow, sources)
    : decideTextDeliverableRetry(kind, workflow, sources);
}
