import type { OutboxEventId } from "~/schemas/outbox";
import {
  logicalWorkflowLaunchIdSchema,
  type LogicalWorkflowLaunchId,
  workflowStepOperationIdSchema,
  type WorkflowStepOperationId,
} from "~/schemas/workflow";

export type { LogicalWorkflowLaunchId, WorkflowStepOperationId };

/**
 * The outbox row exists before Workflow is called, so its ID is the identity
 * that survives a lost `start()` response and every dispatcher retry.
 */
export function logicalWorkflowLaunchId(
  eventId: OutboxEventId,
): LogicalWorkflowLaunchId {
  return logicalWorkflowLaunchIdSchema.parse(`outbox:${eventId}`);
}

/**
 * Provider idempotency is application-owned. SDK step IDs are useful tracing
 * metadata, but a replay or replacement deployment must reach this same key.
 */
export function workflowStepOperationId(input: {
  readonly launchId: LogicalWorkflowLaunchId;
  readonly stepName: string;
}): WorkflowStepOperationId {
  const stepName: string = input.stepName.trim();
  if (stepName === "" || stepName.includes(":")) {
    throw new Error(
      'A workflow step name must be non-blank and cannot contain ":", which separates operation identity segments.',
    );
  }
  return workflowStepOperationIdSchema.parse(
    `workflow-step:v1:${input.launchId}:${stepName}`,
  );
}
