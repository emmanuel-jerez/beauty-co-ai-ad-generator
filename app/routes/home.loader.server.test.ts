import { describe, expect, it } from "vitest";

import {
  generationWorkflowIdSchema,
  type GenerationDeliverableKind,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import type { WorkflowBusinessStatus } from "~/schemas/workflow";

import {
  assembleHomeDashboard,
  HOME_RECENT_WORKFLOW_LIMIT,
} from "./home.loader.server";

function workflow(
  sequence: number,
  status: WorkflowBusinessStatus,
): {
  readonly id: GenerationWorkflowId;
  readonly deliverableKind: GenerationDeliverableKind;
  readonly status: WorkflowBusinessStatus;
  readonly createdAt: Date;
} {
  const id = generationWorkflowIdSchema.parse(
    `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
  );
  return {
    id,
    deliverableKind: "advertorial" as const,
    status,
    createdAt: new Date(`2026-09-0${String(sequence)}T12:00:00.000Z`),
  };
}

describe("Home dashboard assembly", () => {
  it("summarizes current owner work with human-readable recent rows", () => {
    const dashboard = assembleHomeDashboard({
      canCreate: true,
      workflows: [
        workflow(1, "running"),
        workflow(2, "cancel-requested"),
        workflow(3, "failed"),
        workflow(4, "completed"),
        workflow(5, "cancelled"),
      ],
      temporaryOutputs: {
        value: 2,
        earliestExpiry: new Date("2026-09-20T12:00:00.000Z"),
      },
      awaitingLibraryReviewCount: null,
    });

    expect(dashboard.activeWorkflowCount).toBe(2);
    expect(dashboard.failedWorkflowCount).toBe(1);
    expect(dashboard.temporaryOutputCount).toBe(2);
    expect(dashboard.earliestTemporaryExpiry).toBe("2026-09-20T12:00:00.000Z");
    expect(dashboard.recentWorkflows).toHaveLength(HOME_RECENT_WORKFLOW_LIMIT);
    expect(dashboard.recentWorkflows[0]).toMatchObject({
      deliverableLabel: "Advertorial",
      statusLabel: "Running",
      href: "/advertorial/00000000-0000-4000-8000-000000000001",
    });
    expect(dashboard.recentWorkflows[1]?.statusLabel).toBe("Cancelling");
  });

  it("keeps creator and review capabilities independent", () => {
    const dashboard = assembleHomeDashboard({
      canCreate: false,
      workflows: [],
      temporaryOutputs: { value: 0, earliestExpiry: null },
      awaitingLibraryReviewCount: 3,
    });

    expect(dashboard.canCreate).toBe(false);
    expect(dashboard.canViewWorkflows).toBe(false);
    expect(dashboard.awaitingLibraryReviewCount).toBe(3);
    expect(dashboard.recentWorkflows).toEqual([]);
  });
});
