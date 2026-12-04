import { Form } from "react-router";

import { ACTIVE_RUN_STATUSES } from "~/features/text-deliverables/run-page";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";

import type { RunLifecyclePanelProps } from "./RunLifecyclePanel.types";

/**
 * One run's durable lifecycle state and the owner actions it currently
 * supports: cancellation while active, and — for a failed or cancelled run —
 * a retry that commits a fresh run from the same persisted brief and sources.
 * A run that cannot be retried says why instead of hiding the control.
 */
export function RunLifecyclePanel({
  workflow,
  retry,
  actionData,
}: RunLifecyclePanelProps) {
  const active = ACTIVE_RUN_STATUSES.includes(workflow.status);
  const unsuccessful =
    workflow.status === "failed" || workflow.status === "cancelled";
  return (
    <div className="grid gap-2">
      <p role="status" className="text-lg">
        {workflow.status}
      </p>
      {workflow.failureCode === null ? null : (
        <p className="text-sm text-destructive">
          Failure classification: {workflow.failureCode}
        </p>
      )}
      <p className="text-xs text-muted-foreground">Workflow {workflow.id}</p>
      <RetryFeedback actionData={actionData} />
      {active ? (
        <Form method="post">
          <input type="hidden" name="intent" value="cancel" />
          <button
            type="submit"
            className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm"
          >
            Cancel generation
          </button>
        </Form>
      ) : null}
      {unsuccessful && retry.eligible ? (
        <Form method="post">
          <input type="hidden" name="intent" value="retry" />
          <button
            type="submit"
            className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm"
          >
            Retry with the same brief
          </button>
        </Form>
      ) : null}
      {unsuccessful && !retry.eligible ? (
        <p className="text-sm text-muted-foreground">{retry.message}</p>
      ) : null}
    </div>
  );
}

function RetryFeedback({
  actionData,
}: {
  readonly actionData: TextDeliverableActionData | undefined;
}) {
  if (
    actionData === undefined ||
    actionData.success ||
    actionData.intent !== "retry"
  ) {
    return null;
  }
  return (
    <p role="alert" className="text-sm text-destructive">
      {actionData.error}
    </p>
  );
}
