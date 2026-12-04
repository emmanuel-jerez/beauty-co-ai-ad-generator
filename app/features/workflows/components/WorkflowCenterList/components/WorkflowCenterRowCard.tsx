import { Link } from "react-router";

import {
  WORKFLOW_DELIVERABLES,
  workflowRunPath,
} from "~/features/workflows/workflow-deliverables";

import type { WorkflowCenterRowProps } from "../WorkflowCenterList.types";
import { WorkflowLifecycleActions } from "./WorkflowLifecycleActions";
import { WorkflowLineage } from "./WorkflowLineage";
import { WorkflowProgressFacts } from "./WorkflowProgressFacts";
import { WorkflowStatusBadge } from "./WorkflowStatusBadge";

/** The first eight characters: enough to tell runs apart in a list. */
export function shortWorkflowId(workflowId: string): string {
  return workflowId.slice(0, 8);
}

/**
 * One run in the Workflow Center: what it is, where it is in its lifecycle,
 * how far it got, what it came from, and what its owner can do about it now.
 * The deep link lands on the run's own deliverable page, which is the only
 * place generated content and exact-path read grants appear.
 */
export function WorkflowCenterRowCard({
  row,
  actionData,
}: WorkflowCenterRowProps) {
  const descriptor = WORKFLOW_DELIVERABLES[row.deliverableKind];
  return (
    <li className="grid gap-3 rounded-md border border-border p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid gap-1">
          <h3 className="font-medium">
            {descriptor.label} · run {shortWorkflowId(row.id)}
          </h3>
          <p className="text-xs text-muted-foreground">Workflow {row.id}</p>
        </div>
        <WorkflowStatusBadge status={row.status} retrying={row.retrying} />
      </div>
      <FailureClassification failureCode={row.failureCode} />
      <WorkflowProgressFacts row={row} />
      <WorkflowLineage row={row} />
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to={workflowRunPath(row.deliverableKind, row.id)}
          className="cursor-pointer underline"
        >
          Open run {shortWorkflowId(row.id)}
        </Link>
        <WorkflowLifecycleActions row={row} actionData={actionData} />
      </div>
    </li>
  );
}

function FailureClassification({
  failureCode,
}: {
  readonly failureCode: string | null;
}) {
  if (failureCode === null) return null;
  return (
    <p className="text-destructive">Failure classification: {failureCode}</p>
  );
}
