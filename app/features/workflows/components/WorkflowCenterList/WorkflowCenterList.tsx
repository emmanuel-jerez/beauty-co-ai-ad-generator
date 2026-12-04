import { Link } from "react-router";

import {
  WORKFLOW_CENTER_FILTER_LABELS,
  type WorkflowCenterFilter,
} from "~/features/workflows/workflow-center-policy";
import { WORKFLOW_DELIVERABLES } from "~/features/workflows/workflow-deliverables";

import { WorkflowCenterRowCard } from "./components/WorkflowCenterRowCard";
import type { WorkflowCenterListProps } from "./WorkflowCenterList.types";

/**
 * Every run the current filter admits, newest first. Each row renders from
 * the durable read model alone, so the list is the same after a refresh, in a
 * second tab, or after the request that started a run has long ended.
 */
export function WorkflowCenterList({
  rows,
  hasAnyWorkflows,
  filter,
  actionData,
}: WorkflowCenterListProps) {
  if (rows.length === 0) {
    return <EmptyState filter={filter} hasAnyWorkflows={hasAnyWorkflows} />;
  }
  return (
    <ul aria-label="Workflows" className="grid gap-3">
      {rows.map((row) => (
        <WorkflowCenterRowCard key={row.id} row={row} actionData={actionData} />
      ))}
    </ul>
  );
}

function EmptyState({
  filter,
  hasAnyWorkflows,
}: {
  readonly filter: WorkflowCenterFilter;
  readonly hasAnyWorkflows: boolean;
}) {
  if (hasAnyWorkflows && filter !== "all") {
    return (
      <p className="text-sm text-muted-foreground">
        No {WORKFLOW_CENTER_FILTER_LABELS[filter].toLowerCase()} runs.
      </p>
    );
  }
  return (
    <div className="grid gap-3 text-sm text-muted-foreground">
      <p>No generation runs yet. Start one from a deliverable workspace:</p>
      <ul className="flex flex-wrap gap-2">
        {Object.values(WORKFLOW_DELIVERABLES).map((deliverable) => (
          <li key={deliverable.kind}>
            <Link
              to={deliverable.workspacePath}
              className="cursor-pointer rounded-md border border-border px-3 py-1.5 hover:bg-muted"
            >
              {deliverable.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
