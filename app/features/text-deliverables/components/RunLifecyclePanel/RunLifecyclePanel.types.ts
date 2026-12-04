import type { TextDeliverableRetryDecision } from "~/features/text-deliverables/retry-policy";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";

/** The durable lifecycle facts the panel renders, from the workflow row. */
export interface RunLifecycleWorkflow {
  readonly id: string;
  readonly status: string;
  readonly failureCode: string | null;
}

export interface RunLifecyclePanelProps {
  readonly workflow: RunLifecycleWorkflow;
  readonly retry: TextDeliverableRetryDecision;
  readonly actionData: TextDeliverableActionData | undefined;
}
