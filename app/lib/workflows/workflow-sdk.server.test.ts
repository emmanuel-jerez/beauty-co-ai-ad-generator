import { describe, expect, it, vi } from "vitest";

import { outboxEventIdSchema } from "~/schemas/outbox";

import { logicalWorkflowLaunchId } from "./workflow-identity";
import {
  cancelDurableWorkflow,
  startDurableWorkflow,
  WorkflowStartUnconfirmedError,
} from "./workflow-sdk.server";

const launchId = logicalWorkflowLaunchId(
  outboxEventIdSchema.parse("00000000-0000-4000-8000-000000000001"),
);

async function probeWorkflow(_value: string): Promise<string> {
  return "done";
}

describe("startDurableWorkflow", () => {
  it("returns the run ID without waiting for durable completion", async () => {
    const startRun = vi.fn().mockResolvedValue({
      runId: "wrun_123",
      get returnValue(): never {
        throw new Error("returnValue must not be read by the launch request");
      },
    });

    await expect(
      startDurableWorkflow(
        { logicalLaunchId: launchId, workflow: probeWorkflow, args: ["input"] },
        startRun,
      ),
    ).resolves.toEqual({ sdkRunId: "wrun_123" });
    expect(startRun).toHaveBeenCalledWith(probeWorkflow, ["input"]);
  });

  it("classifies every missing start response as ambiguous without leaking it", async () => {
    const startRun = vi
      .fn()
      .mockRejectedValue(new Error("sensitive provider response"));

    const result = startDurableWorkflow(
      { logicalLaunchId: launchId, workflow: probeWorkflow, args: ["input"] },
      startRun,
    );
    await expect(result).rejects.toBeInstanceOf(WorkflowStartUnconfirmedError);
    await expect(result).rejects.not.toThrow(/sensitive provider response/u);
  });
});

describe("cancelDurableWorkflow", () => {
  it("delegates to the SDK run only after the caller's database decision", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const getRunById = vi.fn().mockReturnValue({ cancel });

    await cancelDurableWorkflow("wrun_123", getRunById);

    expect(getRunById).toHaveBeenCalledWith("wrun_123");
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
