import { describe, expect, it } from "vitest";

import { outboxEventIdSchema } from "~/schemas/outbox";

import {
  logicalWorkflowLaunchId,
  workflowStepOperationId,
} from "./workflow-identity";

const EVENT_ID = outboxEventIdSchema.parse(
  "00000000-0000-4000-8000-000000000001",
);

describe("logicalWorkflowLaunchId", () => {
  it("maps every retry of one outbox row to one logical launch", () => {
    expect(logicalWorkflowLaunchId(EVENT_ID)).toBe(
      "outbox:00000000-0000-4000-8000-000000000001",
    );
    expect(logicalWorkflowLaunchId(EVENT_ID)).toBe(
      logicalWorkflowLaunchId(EVENT_ID),
    );
  });
});

describe("workflowStepOperationId", () => {
  it("is stable across SDK runs and step replays", () => {
    const launchId = logicalWorkflowLaunchId(EVENT_ID);

    expect(
      workflowStepOperationId({ launchId, stepName: "generate-copy" }),
    ).toBe(
      "workflow-step:v1:outbox:00000000-0000-4000-8000-000000000001:generate-copy",
    );
  });

  it("rejects a step name that could make two segment lists collide", () => {
    const launchId = logicalWorkflowLaunchId(EVENT_ID);
    expect(() =>
      workflowStepOperationId({ launchId, stepName: "generate:copy" }),
    ).toThrow(/cannot contain/u);
  });
});
