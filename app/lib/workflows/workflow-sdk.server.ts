import { getRun, start } from "workflow/api";

import type { LogicalWorkflowLaunchId } from "./workflow-identity";

export interface StartedWorkflowRun {
  readonly sdkRunId: string;
}

interface WorkflowRunHandle {
  readonly runId: string;
}

type WorkflowFunction<TArgs extends unknown[], TResult> = (
  ...args: TArgs
) => Promise<TResult>;

interface WorkflowMetadata {
  readonly workflowId: string;
}

type StartRun = <TArgs extends unknown[], TResult>(
  workflow: WorkflowFunction<TArgs, TResult> | WorkflowMetadata,
  args: TArgs,
) => Promise<WorkflowRunHandle>;

type GetRunById = (sdkRunId: string) => {
  cancel(): Promise<void>;
};

const startRunWithSdk: StartRun = (workflow, args) => start(workflow, args);
const getRunWithSdk: GetRunById = (sdkRunId: string) => getRun(sdkRunId);

/**
 * Starts and returns after the SDK acknowledges enqueueing. It deliberately
 * never reads `run.returnValue`, so a React Router request cannot wait for the
 * durable workflow to finish.
 */
export async function startDurableWorkflow<TArgs extends unknown[], TResult>(
  input: {
    readonly logicalLaunchId: LogicalWorkflowLaunchId;
    readonly workflow: WorkflowFunction<TArgs, TResult> | WorkflowMetadata;
    readonly args: TArgs;
  },
  startRun: StartRun = startRunWithSdk,
): Promise<StartedWorkflowRun> {
  try {
    const run: WorkflowRunHandle = await startRun(input.workflow, input.args);
    return { sdkRunId: run.runId };
  } catch {
    // The SDK does not expose a caller-supplied run ID. A failed response can
    // therefore mean "not enqueued" or "enqueued but response lost". The
    // dispatcher retries the *logical* launch; the first-step claim suppresses
    // any duplicate physical SDK run.
    throw new WorkflowStartUnconfirmedError(input.logicalLaunchId);
  }
}

/** Invoke only after the application has committed `cancel-requested`. */
export async function cancelDurableWorkflow(
  sdkRunId: string,
  getRunById: GetRunById = getRunWithSdk,
): Promise<void> {
  await getRunById(sdkRunId).cancel();
}

export class WorkflowStartUnconfirmedError extends Error {
  readonly logicalLaunchId: LogicalWorkflowLaunchId;

  constructor(logicalLaunchId: LogicalWorkflowLaunchId) {
    super(
      `Workflow start was not confirmed for logical launch ${logicalLaunchId}; retry the logical launch and let its execution claim suppress any duplicate physical run.`,
    );
    this.name = "WorkflowStartUnconfirmedError";
    this.logicalLaunchId = logicalLaunchId;
  }
}
