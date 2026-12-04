import { Form } from "react-router";

import type { WorkflowCenterActionData } from "~/features/workflows/workflow-center-action.server";
import {
  isActiveWorkflowStatus,
  isUnsuccessfulTerminalStatus,
  type WorkflowCenterRow,
} from "~/features/workflows/workflow-center-policy";

import type { WorkflowCenterRowProps } from "../WorkflowCenterList.types";

/**
 * The owner actions one run currently supports: cancellation while it is
 * active, and — for a failed or cancelled run — a retry that commits a fresh
 * run from the same persisted brief and sources. A run that cannot be retried
 * says why instead of hiding the control. Both submit to the Workflow Center's
 * own action, which re-reads ownership and kind from the row.
 */
export function WorkflowLifecycleActions({
  row,
  actionData,
}: WorkflowCenterRowProps) {
  const active = isActiveWorkflowStatus(row.status);
  const unsuccessful = isUnsuccessfulTerminalStatus(row.status);
  return (
    <>
      <LifecycleForm
        isVisible={active}
        intent="cancel"
        workflowId={row.id}
        label="Cancel generation"
      />
      <LifecycleForm
        isVisible={unsuccessful && row.retry.eligible}
        intent="retry"
        workflowId={row.id}
        label="Retry with the same brief"
      />
      <RetryRefusal row={row} isVisible={unsuccessful && !row.retry.eligible} />
      <ActionFeedback workflowId={row.id} actionData={actionData} />
    </>
  );
}

function LifecycleForm({
  isVisible,
  intent,
  workflowId,
  label,
}: {
  readonly isVisible: boolean;
  readonly intent: "cancel" | "retry";
  readonly workflowId: string;
  readonly label: string;
}) {
  if (!isVisible) return null;
  return (
    <Form method="post">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="workflowId" value={workflowId} />
      <button
        type="submit"
        className="cursor-pointer rounded-md border border-border px-3 py-1.5"
      >
        {label}
      </button>
    </Form>
  );
}

function RetryRefusal({
  row,
  isVisible,
}: {
  readonly row: WorkflowCenterRow;
  readonly isVisible: boolean;
}) {
  if (!isVisible || row.retry.eligible) return null;
  return <p className="text-muted-foreground">{row.retry.message}</p>;
}

function ActionFeedback({
  workflowId,
  actionData,
}: {
  readonly workflowId: string;
  readonly actionData: WorkflowCenterActionData | undefined;
}) {
  if (actionData === undefined || actionData.workflowId !== workflowId) {
    return null;
  }
  return (
    <p role="alert" className="text-destructive">
      {actionData.error}
    </p>
  );
}
