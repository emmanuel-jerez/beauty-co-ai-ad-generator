import {
  workflowLaunchStateSchema,
  workflowSdkRunIdSchema,
  type WorkflowExecutionBinding,
  type WorkflowLaunchState,
} from "~/schemas/workflow";

export type { WorkflowExecutionBinding, WorkflowLaunchState };

export type WorkflowBusinessStatus = WorkflowLaunchState["status"];

export type WorkflowLaunchEvent =
  | {
      /** The dispatcher received a physical ID from `start()`. */
      readonly type: "acknowledge-sdk-start";
      readonly sdkRunId: string;
    }
  | {
      /** The first effectful step is about to perform application work. */
      readonly type: "claim-execution";
      readonly sdkRunId: string;
    }
  | { readonly type: "request-cancellation" }
  | { readonly type: "fail-launch-delivery" }
  | { readonly type: "fail-cancellation-delivery" }
  | {
      readonly type: "complete-successfully";
      readonly sdkRunId: string;
    }
  | { readonly type: "fail-execution"; readonly sdkRunId: string }
  | { readonly type: "confirm-cancellation" };

export type WorkflowLaunchTransitionKind =
  | "record-sdk-run"
  | "sdk-run-already-recorded"
  | "reject-duplicate-sdk-run"
  | "reject-late-sdk-run"
  | "claim-execution"
  | "resume-owner"
  | "suppress-duplicate-execution"
  | "suppress-after-cancellation"
  | "suppress-after-terminal"
  | "reject-non-owner-result"
  | "write-cancel-requested"
  | "already-cancel-requested"
  | "terminal-cancellation-request"
  | "commit-launch-failed"
  | "commit-cancellation-failed"
  | "execution-already-started"
  | "commit-completed"
  | "already-completed"
  | "failure-won"
  | "invalid-successful-completion"
  | "commit-failed"
  | "already-failed"
  | "completion-won"
  | "invalid-failure"
  | "commit-cancelled"
  | "already-cancelled"
  | "terminal-result-won"
  | "cancellation-not-requested";

export interface WorkflowLaunchTransition {
  readonly kind: WorkflowLaunchTransitionKind;
  readonly nextState: WorkflowLaunchState;
  /** Invoke `Run.cancel()` for these IDs only after `nextState` commits. */
  readonly cancelSdkRunIdsAfterCommit: readonly string[];
}

/**
 * The complete logical-launch compare-and-swap contract.
 *
 * `workflowLaunchStateSchema` defines the full legal persisted state space.
 * Callers parse one launch row, pass it and one event here, and compare-and-swap
 * the returned state against the row version they read. A losing caller rereads
 * and decides again. Provider completion and execution failure name their
 * physical run, so only the claimed owner can make those terminal transitions.
 * Launch-delivery exhaustion may terminate only before execution is owned, and
 * SDK cancellation is deliberately an after-commit effect.
 */
export function decideWorkflowLaunchTransition(
  state: WorkflowLaunchState,
  event: WorkflowLaunchEvent,
): WorkflowLaunchTransition {
  const validatedState = workflowLaunchStateSchema.parse(state);

  switch (event.type) {
    case "acknowledge-sdk-start":
      return acknowledgeSdkStart(
        validatedState,
        workflowSdkRunIdSchema.parse(event.sdkRunId),
      );
    case "claim-execution":
      return claimExecution(
        validatedState,
        workflowSdkRunIdSchema.parse(event.sdkRunId),
      );
    case "request-cancellation":
      return requestCancellation(validatedState);
    case "fail-launch-delivery":
      return failLaunchDelivery(validatedState);
    case "fail-cancellation-delivery":
      return failCancellationDelivery(validatedState);
    case "complete-successfully":
      return completeSuccessfully(
        validatedState,
        workflowSdkRunIdSchema.parse(event.sdkRunId),
      );
    case "fail-execution":
      return failExecution(
        validatedState,
        workflowSdkRunIdSchema.parse(event.sdkRunId),
      );
    case "confirm-cancellation":
      return confirmCancellation(validatedState);
  }
}

function acknowledgeSdkStart(
  state: WorkflowLaunchState,
  sdkRunId: string,
): WorkflowLaunchTransition {
  const recordedSdkRunId = executionSdkRunId(state.execution);

  if (recordedSdkRunId === null) {
    if (state.status === "failed") {
      return transition("reject-late-sdk-run", state, [sdkRunId]);
    }
    return transition(
      "record-sdk-run",
      stateWithExecution(state, { kind: "acknowledged", sdkRunId }),
      isCancellationState(state.status) ? [sdkRunId] : [],
    );
  }

  if (recordedSdkRunId === sdkRunId) {
    return transition(
      "sdk-run-already-recorded",
      state,
      isCancellationState(state.status) ? [sdkRunId] : [],
    );
  }

  if (state.status === "completed" || state.status === "failed") {
    return transition("reject-late-sdk-run", state, [sdkRunId]);
  }

  return transition(
    "reject-duplicate-sdk-run",
    state,
    isCancellationState(state.status)
      ? [recordedSdkRunId, sdkRunId]
      : [sdkRunId],
  );
}

function claimExecution(
  state: WorkflowLaunchState,
  candidateSdkRunId: string,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "cancel-requested":
    case "cancelled":
      return transition(
        "suppress-after-cancellation",
        state,
        cancellationTargets(state.execution, candidateSdkRunId),
      );
    case "completed":
    case "failed":
      return transition("suppress-after-terminal", state, [candidateSdkRunId]);
    case "queued": {
      const recordedSdkRunId = executionSdkRunId(state.execution);
      return transition(
        "claim-execution",
        {
          status: "running",
          execution: { kind: "owned", sdkRunId: candidateSdkRunId },
        },
        recordedSdkRunId !== null && recordedSdkRunId !== candidateSdkRunId
          ? [recordedSdkRunId]
          : [],
      );
    }
    case "running":
      return state.execution.sdkRunId === candidateSdkRunId
        ? transition("resume-owner", state)
        : transition("suppress-duplicate-execution", state, [
            candidateSdkRunId,
          ]);
  }
}

function requestCancellation(
  state: WorkflowLaunchState,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "queued":
    case "running":
      return transition(
        "write-cancel-requested",
        {
          status: "cancel-requested",
          execution: state.execution,
        },
        executionSdkRunIds(state.execution),
      );
    case "cancel-requested":
      return transition(
        "already-cancel-requested",
        state,
        executionSdkRunIds(state.execution),
      );
    case "completed":
    case "failed":
      return transition("terminal-cancellation-request", state);
    case "cancelled":
      return transition(
        "terminal-cancellation-request",
        state,
        executionSdkRunIds(state.execution),
      );
  }
}

function failLaunchDelivery(
  state: WorkflowLaunchState,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "queued":
      return transition(
        "commit-launch-failed",
        { status: "failed", execution: state.execution },
        executionSdkRunIds(state.execution),
      );
    case "running":
      return transition("execution-already-started", state);
    case "cancel-requested":
      if (state.execution.kind === "owned") {
        return transition("execution-already-started", state);
      }
      return transition(
        "commit-cancelled",
        { status: "cancelled", execution: state.execution },
        executionSdkRunIds(state.execution),
      );
    case "completed":
    case "failed":
    case "cancelled":
      return transition("terminal-result-won", state);
  }
}

function failCancellationDelivery(
  state: WorkflowLaunchState,
): WorkflowLaunchTransition {
  if (state.status === "cancel-requested") {
    return transition(
      "commit-cancellation-failed",
      { status: "failed", execution: state.execution },
      executionSdkRunIds(state.execution),
    );
  }
  return transition("terminal-result-won", state);
}

function completeSuccessfully(
  state: WorkflowLaunchState,
  reportingSdkRunId: string,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "queued":
      return transition("invalid-successful-completion", state, [
        reportingSdkRunId,
      ]);
    case "running":
      return state.execution.sdkRunId === reportingSdkRunId
        ? transition("commit-completed", {
            status: "completed",
            execution: state.execution,
          })
        : transition("reject-non-owner-result", state, [reportingSdkRunId]);
    case "cancel-requested":
    case "cancelled":
      return transition(
        "suppress-after-cancellation",
        state,
        cancellationTargets(state.execution, reportingSdkRunId),
      );
    case "completed":
      return state.execution.sdkRunId === reportingSdkRunId
        ? transition("already-completed", state)
        : transition("suppress-after-terminal", state, [reportingSdkRunId]);
    case "failed":
      return state.execution.kind === "owned" &&
        state.execution.sdkRunId === reportingSdkRunId
        ? transition("failure-won", state)
        : transition("suppress-after-terminal", state, [reportingSdkRunId]);
  }
}

function failExecution(
  state: WorkflowLaunchState,
  reportingSdkRunId: string,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "queued":
      return transition("invalid-failure", state, [reportingSdkRunId]);
    case "running":
      return state.execution.sdkRunId === reportingSdkRunId
        ? transition("commit-failed", {
            status: "failed",
            execution: state.execution,
          })
        : transition("reject-non-owner-result", state, [reportingSdkRunId]);
    case "cancel-requested":
    case "cancelled":
      return transition(
        "suppress-after-cancellation",
        state,
        cancellationTargets(state.execution, reportingSdkRunId),
      );
    case "completed":
      return state.execution.sdkRunId === reportingSdkRunId
        ? transition("completion-won", state)
        : transition("suppress-after-terminal", state, [reportingSdkRunId]);
    case "failed":
      return state.execution.kind === "owned" &&
        state.execution.sdkRunId === reportingSdkRunId
        ? transition("already-failed", state)
        : transition("suppress-after-terminal", state, [reportingSdkRunId]);
  }
}

function confirmCancellation(
  state: WorkflowLaunchState,
): WorkflowLaunchTransition {
  switch (state.status) {
    case "cancel-requested":
      return transition("commit-cancelled", {
        status: "cancelled",
        execution: state.execution,
      });
    case "cancelled":
      return transition("already-cancelled", state);
    case "completed":
    case "failed":
      return transition("terminal-result-won", state);
    case "queued":
    case "running":
      return transition("cancellation-not-requested", state);
  }
}

function stateWithExecution(
  state: WorkflowLaunchState,
  execution: WorkflowExecutionBinding,
): WorkflowLaunchState {
  return workflowLaunchStateSchema.parse({ ...state, execution });
}

function transition(
  kind: WorkflowLaunchTransitionKind,
  nextState: WorkflowLaunchState,
  cancelSdkRunIdsAfterCommit: readonly string[] = [],
): WorkflowLaunchTransition {
  return {
    kind,
    nextState: workflowLaunchStateSchema.parse(nextState),
    cancelSdkRunIdsAfterCommit: [...new Set(cancelSdkRunIdsAfterCommit)],
  };
}

function isCancellationState(status: WorkflowBusinessStatus): boolean {
  return status === "cancel-requested" || status === "cancelled";
}

function executionSdkRunId(execution: WorkflowExecutionBinding): string | null {
  return execution.kind === "unassigned" ? null : execution.sdkRunId;
}

function executionSdkRunIds(
  execution: WorkflowExecutionBinding,
): readonly string[] {
  const sdkRunId = executionSdkRunId(execution);
  return sdkRunId === null ? [] : [sdkRunId];
}

function cancellationTargets(
  execution: WorkflowExecutionBinding,
  candidateSdkRunId: string,
): readonly string[] {
  return [...executionSdkRunIds(execution), candidateSdkRunId];
}
