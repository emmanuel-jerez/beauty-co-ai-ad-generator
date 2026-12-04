import { describe, expect, it } from "vitest";

import {
  countWorkflowCenterRows,
  decideWorkflowCenterRetry,
  filterWorkflowCenterRows,
  isRetryingWorkflow,
  readWorkflowCenterFilter,
  WORKFLOW_CENTER_FILTERS,
  workflowCenterPath,
} from "./workflow-center-policy";

const rows = [
  { id: "queued", status: "queued", retrying: false },
  { id: "running", status: "running", retrying: false },
  { id: "cancelling", status: "cancel-requested", retrying: false },
  { id: "completed", status: "completed", retrying: false },
  { id: "failed", status: "failed", retrying: true },
  { id: "cancelled", status: "cancelled", retrying: false },
];

describe("Workflow Center filters", () => {
  it("names every lifecycle state the brief lists, plus the cross-cutting views", () => {
    expect(WORKFLOW_CENTER_FILTERS).toEqual([
      "all",
      "active",
      "queued",
      "running",
      "completed",
      "failed",
      "cancelled",
      "retrying",
    ]);
  });

  it("counts every row under all and under exactly its own filters", () => {
    expect(countWorkflowCenterRows(rows)).toEqual({
      all: 6,
      active: 3,
      queued: 1,
      running: 1,
      completed: 1,
      failed: 1,
      cancelled: 1,
      retrying: 1,
    });
  });

  it("treats queued, running, and cancel-requested runs as active", () => {
    expect(
      filterWorkflowCenterRows(rows, "active").map((row) => row.id),
    ).toEqual(["queued", "running", "cancelling"]);
  });

  it("shows only the retrying runs under the retrying filter", () => {
    expect(
      filterWorkflowCenterRows(rows, "retrying").map((row) => row.id),
    ).toEqual(["failed"]);
  });

  it("keeps a lifecycle filter to its exact status", () => {
    expect(
      filterWorkflowCenterRows(rows, "running").map((row) => row.id),
    ).toEqual(["running"]);
    expect(
      filterWorkflowCenterRows(rows, "cancelled").map((row) => row.id),
    ).toEqual(["cancelled"]);
  });

  it("reads an absent filter as everything and a known one as itself", () => {
    expect(readWorkflowCenterFilter(new URLSearchParams())).toBe("all");
    expect(readWorkflowCenterFilter(new URLSearchParams("status=failed"))).toBe(
      "failed",
    );
  });

  it("refuses a filter outside the vocabulary as a private 400", () => {
    let thrown: unknown;
    try {
      readWorkflowCenterFilter(new URLSearchParams("status=bogus"));
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown instanceof Response).toBe(true);
    if (thrown instanceof Response) {
      expect(thrown.status).toBe(400);
      expect(thrown.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });

  it("links the all view to the bare path and every other view to its parameter", () => {
    expect(workflowCenterPath("all")).toBe("/workflows");
    expect(workflowCenterPath("retrying")).toBe("/workflows?status=retrying");
  });
});

describe("isRetryingWorkflow", () => {
  it("is true only for an unsuccessful terminal run with an active retry", () => {
    expect(isRetryingWorkflow("failed", ["running"])).toBe(true);
    expect(isRetryingWorkflow("cancelled", ["queued"])).toBe(true);
    expect(
      isRetryingWorkflow("failed", ["completed", "cancel-requested"]),
    ).toBe(true);
  });

  it("is false once every retry is terminal, and never for a successful or active run", () => {
    expect(isRetryingWorkflow("failed", ["completed"])).toBe(false);
    expect(isRetryingWorkflow("failed", [])).toBe(false);
    expect(isRetryingWorkflow("completed", ["running"])).toBe(false);
    expect(isRetryingWorkflow("running", ["running"])).toBe(false);
  });
});

describe("decideWorkflowCenterRetry", () => {
  const adBrief = {
    deliverableKind: "tof_ad",
    outputMode: "copy_only",
    quantity: 1,
    placements: [{ name: "Meta feed", aspectRatio: "4:5" }],
    callToAction: "Shop now",
    requiredBadges: [],
    requiredClaims: [],
    prohibitedClaims: [],
  };
  const textBrief = {
    deliverableKind: "advertorial",
    angle: "The barrier story",
    supportingClaims: [],
    restrictions: [],
  };

  it("routes an ad run to the ad retry policy", () => {
    expect(
      decideWorkflowCenterRetry(
        "tof_ad",
        { status: "failed", deliverableKind: "tof_ad", briefContext: adBrief },
        [{ kind: "library_reference" }],
      ),
    ).toEqual({ eligible: true });
  });

  it("routes a text run to the text retry policy", () => {
    expect(
      decideWorkflowCenterRetry(
        "advertorial",
        {
          status: "cancelled",
          deliverableKind: "advertorial",
          briefContext: textBrief,
        },
        [{ kind: "workflow_input" }],
      ),
    ).toMatchObject({ eligible: false, reason: "temporary_upload_consumed" });
  });

  it("refuses an active run and a brief that no longer matches its kind", () => {
    expect(
      decideWorkflowCenterRetry(
        "creator_brief",
        {
          status: "running",
          deliverableKind: "creator_brief",
          briefContext: textBrief,
        },
        [],
      ),
    ).toMatchObject({ eligible: false, reason: "not_terminal" });
    expect(
      decideWorkflowCenterRetry(
        "bof_ad",
        { status: "failed", deliverableKind: "bof_ad", briefContext: adBrief },
        [],
      ),
    ).toMatchObject({ eligible: false, reason: "brief_invalid" });
  });
});
