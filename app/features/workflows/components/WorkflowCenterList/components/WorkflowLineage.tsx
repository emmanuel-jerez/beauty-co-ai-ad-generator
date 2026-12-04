import { Link } from "react-router";

import type { WorkflowCenterRow } from "~/features/workflows/workflow-center-policy";
import { workflowRunPath } from "~/features/workflows/workflow-deliverables";

import { shortWorkflowId } from "./WorkflowCenterRowCard";

/**
 * Retry lineage from the append-only audit record: the terminal run a fresh
 * retry came from, and the fresh runs a terminal run was retried as. A retry
 * keeps the original's kind, so every link lands on the same deliverable's
 * run page.
 */
export function WorkflowLineage({ row }: { readonly row: WorkflowCenterRow }) {
  if (
    row.retriedFromWorkflowId === null &&
    row.retriedByWorkflowIds.length === 0
  ) {
    return null;
  }
  return (
    <div className="grid gap-1 text-xs text-muted-foreground">
      <RetriedFrom row={row} />
      <RetriedBy row={row} />
    </div>
  );
}

function RetriedFrom({ row }: { readonly row: WorkflowCenterRow }) {
  if (row.retriedFromWorkflowId === null) return null;
  return (
    <p>
      Retry of run{" "}
      <Link
        className="cursor-pointer underline"
        to={workflowRunPath(row.deliverableKind, row.retriedFromWorkflowId)}
      >
        {shortWorkflowId(row.retriedFromWorkflowId)}
      </Link>
    </p>
  );
}

function RetriedBy({ row }: { readonly row: WorkflowCenterRow }) {
  if (row.retriedByWorkflowIds.length === 0) return null;
  return (
    <p>
      Retried as{" "}
      {row.retriedByWorkflowIds.map((workflowId, index) => (
        <span key={workflowId}>
          {index === 0 ? "" : ", "}
          run{" "}
          <Link
            className="cursor-pointer underline"
            to={workflowRunPath(row.deliverableKind, workflowId)}
          >
            {shortWorkflowId(workflowId)}
          </Link>
        </span>
      ))}
    </p>
  );
}
