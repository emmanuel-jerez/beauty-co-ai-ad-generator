import { getWorkflowMetadata, sleep } from "workflow";

export interface WorkflowCompatibilityInput {
  readonly logicalLaunchId: string;
  readonly operationId: string;
  /** Gives the shared Preview smoke a deterministic cancellation window. */
  readonly pauseForCancellation?: boolean;
}

export interface WorkflowCompatibilityResult {
  readonly logicalLaunchId: string;
  readonly operationId: string;
  readonly workflowRunId: string;
  readonly stepCompleted: true;
}

export async function workflowCompatibilityProbe(
  input: WorkflowCompatibilityInput,
): Promise<WorkflowCompatibilityResult> {
  "use workflow";

  const { workflowRunId } = getWorkflowMetadata();
  if (input.pauseForCancellation === true) {
    await sleep("2 minutes");
  }
  return completeCompatibilityStep(
    input.logicalLaunchId,
    input.operationId,
    workflowRunId,
  );
}

async function completeCompatibilityStep(
  logicalLaunchId: string,
  operationId: string,
  workflowRunId: string,
): Promise<WorkflowCompatibilityResult> {
  "use step";

  return {
    logicalLaunchId,
    operationId,
    workflowRunId,
    stepCompleted: true,
  };
}
