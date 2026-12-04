import { describe, expect, it } from "vitest";

import { workflowLaunchStateSchema } from "~/schemas/workflow";

import {
  decideWorkflowLaunchTransition,
  type WorkflowLaunchEvent,
  type WorkflowLaunchState,
  type WorkflowLaunchTransition,
  type WorkflowLaunchTransitionKind,
} from "./workflow-lifecycle";

const SDK_RUN_ID = "wrun_1";

const QUEUED: WorkflowLaunchState = {
  status: "queued",
  execution: { kind: "unassigned" },
};

type MatrixEventName =
  | "acknowledge"
  | "claim"
  | "cancel"
  | "fail-launch-delivery"
  | "complete"
  | "fail"
  | "confirm-cancellation";

interface MatrixCase {
  readonly name: string;
  readonly state: WorkflowLaunchState;
  readonly expected: Readonly<
    Record<MatrixEventName, WorkflowLaunchTransitionKind>
  >;
}

const MATRIX_EVENTS: Readonly<Record<MatrixEventName, WorkflowLaunchEvent>> = {
  acknowledge: { type: "acknowledge-sdk-start", sdkRunId: SDK_RUN_ID },
  claim: { type: "claim-execution", sdkRunId: SDK_RUN_ID },
  cancel: { type: "request-cancellation" },
  "fail-launch-delivery": { type: "fail-launch-delivery" },
  complete: { type: "complete-successfully", sdkRunId: SDK_RUN_ID },
  fail: { type: "fail-execution", sdkRunId: SDK_RUN_ID },
  "confirm-cancellation": { type: "confirm-cancellation" },
};

const MATRIX_EVENT_NAMES: readonly MatrixEventName[] = [
  "acknowledge",
  "claim",
  "cancel",
  "fail-launch-delivery",
  "complete",
  "fail",
  "confirm-cancellation",
];

const MATRIX_CASES: readonly MatrixCase[] = [
  {
    name: "queued / unassigned",
    state: QUEUED,
    expected: {
      acknowledge: "record-sdk-run",
      claim: "claim-execution",
      cancel: "write-cancel-requested",
      "fail-launch-delivery": "commit-launch-failed",
      complete: "invalid-successful-completion",
      fail: "invalid-failure",
      "confirm-cancellation": "cancellation-not-requested",
    },
  },
  {
    name: "queued / acknowledged",
    state: {
      status: "queued",
      execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "claim-execution",
      cancel: "write-cancel-requested",
      "fail-launch-delivery": "commit-launch-failed",
      complete: "invalid-successful-completion",
      fail: "invalid-failure",
      "confirm-cancellation": "cancellation-not-requested",
    },
  },
  {
    name: "running / owned",
    state: {
      status: "running",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "resume-owner",
      cancel: "write-cancel-requested",
      "fail-launch-delivery": "execution-already-started",
      complete: "commit-completed",
      fail: "commit-failed",
      "confirm-cancellation": "cancellation-not-requested",
    },
  },
  {
    name: "cancel requested / unassigned",
    state: {
      status: "cancel-requested",
      execution: { kind: "unassigned" },
    },
    expected: {
      acknowledge: "record-sdk-run",
      claim: "suppress-after-cancellation",
      cancel: "already-cancel-requested",
      "fail-launch-delivery": "commit-cancelled",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "commit-cancelled",
    },
  },
  {
    name: "cancel requested / acknowledged",
    state: {
      status: "cancel-requested",
      execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-cancellation",
      cancel: "already-cancel-requested",
      "fail-launch-delivery": "commit-cancelled",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "commit-cancelled",
    },
  },
  {
    name: "cancel requested / owned",
    state: {
      status: "cancel-requested",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-cancellation",
      cancel: "already-cancel-requested",
      "fail-launch-delivery": "execution-already-started",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "commit-cancelled",
    },
  },
  {
    name: "completed / owned",
    state: {
      status: "completed",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-terminal",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "already-completed",
      fail: "completion-won",
      "confirm-cancellation": "terminal-result-won",
    },
  },
  {
    name: "failed / unassigned",
    state: {
      status: "failed",
      execution: { kind: "unassigned" },
    },
    expected: {
      acknowledge: "reject-late-sdk-run",
      claim: "suppress-after-terminal",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "suppress-after-terminal",
      fail: "suppress-after-terminal",
      "confirm-cancellation": "terminal-result-won",
    },
  },
  {
    name: "failed / acknowledged",
    state: {
      status: "failed",
      execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-terminal",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "suppress-after-terminal",
      fail: "suppress-after-terminal",
      "confirm-cancellation": "terminal-result-won",
    },
  },
  {
    name: "failed / owned",
    state: {
      status: "failed",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-terminal",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "failure-won",
      fail: "already-failed",
      "confirm-cancellation": "terminal-result-won",
    },
  },
  {
    name: "cancelled / unassigned",
    state: {
      status: "cancelled",
      execution: { kind: "unassigned" },
    },
    expected: {
      acknowledge: "record-sdk-run",
      claim: "suppress-after-cancellation",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "already-cancelled",
    },
  },
  {
    name: "cancelled / acknowledged",
    state: {
      status: "cancelled",
      execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-cancellation",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "already-cancelled",
    },
  },
  {
    name: "cancelled / owned",
    state: {
      status: "cancelled",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
    expected: {
      acknowledge: "sdk-run-already-recorded",
      claim: "suppress-after-cancellation",
      cancel: "terminal-cancellation-request",
      "fail-launch-delivery": "terminal-result-won",
      complete: "suppress-after-cancellation",
      fail: "suppress-after-cancellation",
      "confirm-cancellation": "already-cancelled",
    },
  },
];

function decide(
  state: WorkflowLaunchState,
  event: WorkflowLaunchEvent,
): WorkflowLaunchTransition {
  return decideWorkflowLaunchTransition(state, event);
}

describe("cancellation delivery exhaustion", () => {
  it("terminalizes without retaining active-workflow capacity", () => {
    const transition = decideWorkflowLaunchTransition(
      {
        status: "cancel-requested",
        execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
      },
      { type: "fail-cancellation-delivery" },
    );

    expect(transition).toEqual({
      kind: "commit-cancellation-failed",
      nextState: {
        status: "failed",
        execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
      },
      cancelSdkRunIdsAfterCommit: [SDK_RUN_ID],
    });
  });
});

describe("the complete persisted state/event matrix", () => {
  for (const matrixCase of MATRIX_CASES) {
    for (const eventName of MATRIX_EVENT_NAMES) {
      it(`${matrixCase.name} handles ${eventName}`, () => {
        const result = decide(matrixCase.state, MATRIX_EVENTS[eventName]);
        expect(result.kind).toBe(matrixCase.expected[eventName]);
        expect(
          workflowLaunchStateSchema.safeParse(result.nextState).success,
        ).toBe(true);
      });
    }
  }
});

describe("the start/cancellation compare-and-swap", () => {
  it("attaches and cancels a run acknowledged after cancellation committed", () => {
    const cancelledFirst = decide(QUEUED, { type: "request-cancellation" });
    expect(cancelledFirst).toEqual({
      kind: "write-cancel-requested",
      nextState: {
        status: "cancel-requested",
        execution: { kind: "unassigned" },
      },
      cancelSdkRunIdsAfterCommit: [],
    });

    const lateAcknowledgement = decide(cancelledFirst.nextState, {
      type: "acknowledge-sdk-start",
      sdkRunId: "wrun_late",
    });
    expect(lateAcknowledgement).toEqual({
      kind: "record-sdk-run",
      nextState: {
        status: "cancel-requested",
        execution: { kind: "acknowledged", sdkRunId: "wrun_late" },
      },
      cancelSdkRunIdsAfterCommit: ["wrun_late"],
    });

    expect(
      decide(lateAcknowledgement.nextState, {
        type: "claim-execution",
        sdkRunId: "wrun_late",
      }),
    ).toMatchObject({
      kind: "suppress-after-cancellation",
      cancelSdkRunIdsAfterCommit: ["wrun_late"],
    });
  });

  it("cancels the recorded run when start acknowledgement wins first", () => {
    const startFirst = decide(QUEUED, {
      type: "acknowledge-sdk-start",
      sdkRunId: "wrun_first",
    });

    expect(
      decide(startFirst.nextState, { type: "request-cancellation" }),
    ).toEqual({
      kind: "write-cancel-requested",
      nextState: {
        status: "cancel-requested",
        execution: { kind: "acknowledged", sdkRunId: "wrun_first" },
      },
      cancelSdkRunIdsAfterCommit: ["wrun_first"],
    });
  });

  it("retries and deduplicates every after-commit cancellation target", () => {
    const state: WorkflowLaunchState = {
      status: "cancel-requested",
      execution: { kind: "owned", sdkRunId: "wrun_owner" },
    };
    expect(
      decide(state, {
        type: "acknowledge-sdk-start",
        sdkRunId: "wrun_retry",
      }),
    ).toMatchObject({
      kind: "reject-duplicate-sdk-run",
      cancelSdkRunIdsAfterCommit: ["wrun_owner", "wrun_retry"],
    });
    expect(
      decide(state, { type: "claim-execution", sdkRunId: "wrun_owner" }),
    ).toMatchObject({
      cancelSdkRunIdsAfterCommit: ["wrun_owner"],
    });
  });

  it("keeps an owned cancellation pending until physical cancellation is confirmed", () => {
    const cancelRequested: WorkflowLaunchState = {
      status: "cancel-requested",
      execution: { kind: "owned", sdkRunId: "wrun_owner" },
    };
    const deliveryExhausted = decide(cancelRequested, {
      type: "fail-launch-delivery",
    });

    expect(deliveryExhausted).toEqual({
      kind: "execution-already-started",
      nextState: cancelRequested,
      cancelSdkRunIdsAfterCommit: [],
    });
    expect(
      decide(deliveryExhausted.nextState, { type: "confirm-cancellation" }),
    ).toEqual({
      kind: "commit-cancelled",
      nextState: {
        status: "cancelled",
        execution: { kind: "owned", sdkRunId: "wrun_owner" },
      },
      cancelSdkRunIdsAfterCommit: [],
    });
  });
});

describe("physical execution ownership and terminal results", () => {
  it("atomically replaces an acknowledged run when another run reaches the effect first", () => {
    const acknowledged: WorkflowLaunchState = {
      status: "queued",
      execution: { kind: "acknowledged", sdkRunId: "wrun_acknowledged" },
    };
    expect(
      decide(acknowledged, {
        type: "claim-execution",
        sdkRunId: "wrun_effect_first",
      }),
    ).toEqual({
      kind: "claim-execution",
      nextState: {
        status: "running",
        execution: { kind: "owned", sdkRunId: "wrun_effect_first" },
      },
      cancelSdkRunIdsAfterCommit: ["wrun_acknowledged"],
    });
  });

  it("lets only the owner complete or fail the launch", () => {
    const running: WorkflowLaunchState = {
      status: "running",
      execution: { kind: "owned", sdkRunId: "wrun_owner" },
    };
    for (const type of ["complete-successfully", "fail-execution"] as const) {
      expect(decide(running, { type, sdkRunId: "wrun_other" })).toEqual({
        kind: "reject-non-owner-result",
        nextState: running,
        cancelSdkRunIdsAfterCommit: ["wrun_other"],
      });
    }
  });

  it("rejects duplicate and late acknowledgements by physical ID class", () => {
    const states: readonly {
      readonly state: WorkflowLaunchState;
      readonly expected: WorkflowLaunchTransitionKind;
    }[] = [
      {
        state: {
          status: "queued",
          execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
        },
        expected: "reject-duplicate-sdk-run",
      },
      {
        state: {
          status: "running",
          execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
        },
        expected: "reject-duplicate-sdk-run",
      },
      {
        state: {
          status: "completed",
          execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
        },
        expected: "reject-late-sdk-run",
      },
      {
        state: {
          status: "failed",
          execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
        },
        expected: "reject-late-sdk-run",
      },
    ];

    for (const entry of states) {
      expect(
        decide(entry.state, {
          type: "acknowledge-sdk-start",
          sdkRunId: "wrun_other",
        }),
      ).toMatchObject({
        kind: entry.expected,
        cancelSdkRunIdsAfterCommit: ["wrun_other"],
      });
    }
  });

  it("suppresses a second execution claim without changing ownership", () => {
    const running: WorkflowLaunchState = {
      status: "running",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    };
    expect(
      decide(running, { type: "claim-execution", sdkRunId: "wrun_other" }),
    ).toEqual({
      kind: "suppress-duplicate-execution",
      nextState: running,
      cancelSdkRunIdsAfterCommit: ["wrun_other"],
    });
  });

  it("suppresses non-owner results after either non-cancellation terminal", () => {
    for (const status of ["completed", "failed"] as const) {
      const terminal: WorkflowLaunchState = {
        status,
        execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
      };
      for (const type of ["complete-successfully", "fail-execution"] as const) {
        expect(
          decide(terminal, { type, sdkRunId: "wrun_other" }),
        ).toMatchObject({
          kind: "suppress-after-terminal",
          cancelSdkRunIdsAfterCommit: ["wrun_other"],
        });
      }
    }
  });

  it("commits failure as an idempotent non-cancellation terminal state", () => {
    const running: WorkflowLaunchState = {
      status: "running",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    };
    const failed = decide(running, {
      type: "fail-execution",
      sdkRunId: SDK_RUN_ID,
    });
    expect(failed).toMatchObject({
      kind: "commit-failed",
      nextState: { status: "failed" },
    });
    expect(
      decide(failed.nextState, {
        type: "fail-execution",
        sdkRunId: SDK_RUN_ID,
      }).kind,
    ).toBe("already-failed");
    expect(
      decide(failed.nextState, {
        type: "complete-successfully",
        sdkRunId: SDK_RUN_ID,
      }).kind,
    ).toBe("failure-won");
  });

  it("suppresses a provider result after cancellation wins", () => {
    const state: WorkflowLaunchState = {
      status: "cancel-requested",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    };
    expect(
      decide(state, {
        type: "complete-successfully",
        sdkRunId: SDK_RUN_ID,
      }),
    ).toMatchObject({
      kind: "suppress-after-cancellation",
      cancelSdkRunIdsAfterCommit: [SDK_RUN_ID],
    });
  });
});

describe("persisted launch-state validation", () => {
  it.each([
    {
      status: "running",
      execution: { kind: "unassigned" },
    },
    {
      status: "completed",
      execution: { kind: "acknowledged", sdkRunId: SDK_RUN_ID },
    },
    {
      status: "queued",
      execution: { kind: "owned", sdkRunId: SDK_RUN_ID },
    },
  ])("rejects an illegal status/execution binding: %o", (state) => {
    expect(workflowLaunchStateSchema.safeParse(state).success).toBe(false);
  });

  it("rejects blank, padded, and persisted malformed SDK run IDs", () => {
    for (const sdkRunId of ["", " wrun_padded "]) {
      expect(() =>
        decide(QUEUED, { type: "acknowledge-sdk-start", sdkRunId }),
      ).toThrow(/Workflow SDK run ID/u);
      expect(
        workflowLaunchStateSchema.safeParse({
          status: "running",
          execution: { kind: "owned", sdkRunId },
        }).success,
      ).toBe(false);
    }
  });
});
