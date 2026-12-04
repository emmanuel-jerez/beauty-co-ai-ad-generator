import { describe, expect, it } from "vitest";

import {
  assembleWorkflowCenterRows,
  readRetryLineage,
  type WorkflowCenterWorkflowRecord,
} from "./workflow-center-rows";

const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const RETRY = "22222222-2222-4222-8222-222222222222";
const LATER_RETRY = "33333333-3333-4333-8333-333333333333";
const COMPLETED = "44444444-4444-4444-8444-444444444444";

const advertorialBrief = {
  deliverableKind: "advertorial",
  angle: "The barrier story",
  supportingClaims: [],
  restrictions: [],
};
const tofBrief = {
  deliverableKind: "tof_ad",
  outputMode: "image_and_copy",
  quantity: 2,
  placements: [{ name: "Meta feed", aspectRatio: "4:5" }],
  callToAction: "Shop now",
  requiredBadges: [],
  requiredClaims: [],
  prohibitedClaims: [],
};

function workflow(
  overrides: Partial<WorkflowCenterWorkflowRecord> &
    Pick<WorkflowCenterWorkflowRecord, "id" | "status">,
): WorkflowCenterWorkflowRecord {
  return {
    deliverableKind: "advertorial",
    failureCode: null,
    briefContext: advertorialBrief,
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
    terminalAt: null,
    ...overrides,
  };
}

describe("readRetryLineage", () => {
  it("reads the fresh run and its origin from the audit metadata", () => {
    expect(
      readRetryLineage([
        {
          targetId: RETRY,
          metadata: {
            deliverableKind: "advertorial",
            retriedFromWorkflowId: ORIGINAL,
            launchEventId: "55555555-5555-4555-8555-555555555555",
          },
        },
      ]),
    ).toEqual([{ workflowId: RETRY, retriedFromWorkflowId: ORIGINAL }]);
  });

  it("ignores a record that does not name both runs rather than guessing", () => {
    expect(
      readRetryLineage([
        { targetId: null, metadata: { retriedFromWorkflowId: ORIGINAL } },
        { targetId: RETRY, metadata: { retriedFromWorkflowId: "not-a-uuid" } },
        { targetId: RETRY, metadata: "not an object" },
      ]),
    ).toEqual([]);
  });
});

describe("assembleWorkflowCenterRows", () => {
  const rows = assembleWorkflowCenterRows({
    workflows: [
      workflow({
        id: LATER_RETRY,
        status: "queued",
        createdAt: new Date("2026-09-01T14:00:00.000Z"),
      }),
      workflow({
        id: COMPLETED,
        deliverableKind: "tof_ad",
        briefContext: tofBrief,
        status: "completed",
        createdAt: new Date("2026-09-01T13:30:00.000Z"),
        terminalAt: new Date("2026-09-01T13:45:00.000Z"),
      }),
      workflow({
        id: RETRY,
        status: "failed",
        failureCode: "no_acceptable_candidate",
        createdAt: new Date("2026-09-01T13:00:00.000Z"),
        terminalAt: new Date("2026-09-01T13:10:00.000Z"),
      }),
      workflow({
        id: ORIGINAL,
        status: "failed",
        failureCode: "provider_unavailable",
        createdAt: new Date("2026-09-01T12:00:00.000Z"),
        terminalAt: new Date("2026-09-01T12:05:00.000Z"),
      }),
    ],
    attempts: [
      // Out of numeric order on purpose: the latest attempt is the highest
      // number, not the last row returned.
      { generationWorkflowId: COMPLETED, attemptNumber: 2, status: "accepted" },
      { generationWorkflowId: COMPLETED, attemptNumber: 1, status: "rejected" },
      { generationWorkflowId: ORIGINAL, attemptNumber: 1, status: "failed" },
    ],
    outputs: [
      {
        generationWorkflowId: COMPLETED,
        retentionClass: "temporary",
        expiresAt: new Date("2026-10-01T00:00:00.000Z"),
        deletedAt: null,
      },
      {
        generationWorkflowId: COMPLETED,
        retentionClass: "temporary",
        expiresAt: new Date("2026-09-20T00:00:00.000Z"),
        deletedAt: null,
      },
      // A deleted version no longer bounds anything.
      {
        generationWorkflowId: COMPLETED,
        retentionClass: "temporary",
        expiresAt: new Date("2026-09-05T00:00:00.000Z"),
        deletedAt: new Date("2026-09-04T00:00:00.000Z"),
      },
    ],
    temporaryOutputs: [
      {
        generationWorkflowId: COMPLETED,
        outputCount: 1,
        earliestExpiry: new Date("2026-10-01T00:00:00.000Z"),
      },
    ],
    sources: [
      { generationWorkflowId: ORIGINAL, kind: "pasted_text" },
      { generationWorkflowId: ORIGINAL, kind: "library_reference" },
      { generationWorkflowId: COMPLETED, kind: "library_reference" },
    ],
    lineage: [
      // Recorded newest first to prove successors are ordered by creation.
      { workflowId: LATER_RETRY, retriedFromWorkflowId: ORIGINAL },
      { workflowId: RETRY, retriedFromWorkflowId: ORIGINAL },
    ],
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  it("keeps the workflows' newest-first order", () => {
    expect(rows.map((row) => row.id)).toEqual([
      LATER_RETRY,
      COMPLETED,
      RETRY,
      ORIGINAL,
    ]);
  });

  it("counts attempts, accepted attempts, versions, and sources per run", () => {
    expect(byId.get(COMPLETED)).toMatchObject({
      deliverableKind: "tof_ad",
      attemptCount: 2,
      acceptedAttemptCount: 1,
      latestAttemptStatus: "accepted",
      versionCount: 3,
      sourceCount: 1,
    });
    expect(byId.get(ORIGINAL)).toMatchObject({
      attemptCount: 1,
      acceptedAttemptCount: 0,
      latestAttemptStatus: "failed",
      versionCount: 0,
      sourceCount: 2,
    });
    expect(byId.get(LATER_RETRY)).toMatchObject({
      attemptCount: 0,
      latestAttemptStatus: null,
    });
  });

  it("reports the earliest live temporary expiry and none where nothing is temporary", () => {
    expect(byId.get(COMPLETED)?.temporaryUntil).toEqual(
      new Date("2026-10-01T00:00:00.000Z"),
    );
    expect(byId.get(ORIGINAL)?.temporaryUntil).toBeNull();
  });

  it("links retry lineage both ways, successors oldest first", () => {
    expect(byId.get(ORIGINAL)).toMatchObject({
      retriedFromWorkflowId: null,
      retriedByWorkflowIds: [RETRY, LATER_RETRY],
    });
    expect(byId.get(RETRY)).toMatchObject({
      retriedFromWorkflowId: ORIGINAL,
      retriedByWorkflowIds: [],
    });
    expect(byId.get(LATER_RETRY)?.retriedFromWorkflowId).toBe(ORIGINAL);
  });

  it("marks the original as retrying while its latest retry is still active", () => {
    expect(byId.get(ORIGINAL)?.retrying).toBe(true);
    // The first retry failed too and has no retry of its own.
    expect(byId.get(RETRY)?.retrying).toBe(false);
    expect(byId.get(LATER_RETRY)?.retrying).toBe(false);
    expect(byId.get(COMPLETED)?.retrying).toBe(false);
  });

  it("carries each run's own retry decision", () => {
    expect(byId.get(ORIGINAL)?.retry).toEqual({ eligible: true });
    expect(byId.get(COMPLETED)?.retry).toMatchObject({
      eligible: false,
      reason: "not_terminal",
    });
  });

  it("stops marking a run as retrying once every retry is terminal", () => {
    const settled = assembleWorkflowCenterRows({
      workflows: [
        workflow({
          id: RETRY,
          status: "completed",
          createdAt: new Date("2026-09-01T13:00:00.000Z"),
          terminalAt: new Date("2026-09-01T13:10:00.000Z"),
        }),
        workflow({
          id: ORIGINAL,
          status: "failed",
          failureCode: "provider_unavailable",
          terminalAt: new Date("2026-09-01T12:05:00.000Z"),
        }),
      ],
      attempts: [],
      outputs: [],
      temporaryOutputs: [],
      sources: [],
      lineage: [{ workflowId: RETRY, retriedFromWorkflowId: ORIGINAL }],
    });
    expect(settled.find((row) => row.id === ORIGINAL)).toMatchObject({
      retrying: false,
      retriedByWorkflowIds: [RETRY],
    });
  });

  it("keeps a successor outside the loaded window as a trailing link", () => {
    const partial = assembleWorkflowCenterRows({
      workflows: [
        workflow({
          id: ORIGINAL,
          status: "cancelled",
          terminalAt: new Date("2026-09-01T12:05:00.000Z"),
        }),
      ],
      attempts: [],
      outputs: [],
      temporaryOutputs: [],
      sources: [],
      lineage: [{ workflowId: RETRY, retriedFromWorkflowId: ORIGINAL }],
    });
    expect(partial[0]).toMatchObject({
      retriedByWorkflowIds: [RETRY],
      // Its status is unknown here, so it cannot vouch for an active retry.
      retrying: false,
    });
  });

  it("leaves out a run whose persisted kind is outside the shared vocabulary", () => {
    expect(
      assembleWorkflowCenterRows({
        workflows: [
          workflow({
            id: ORIGINAL,
            status: "queued",
            deliverableKind: "poster",
          }),
        ],
        attempts: [],
        outputs: [],
        temporaryOutputs: [],
        sources: [],
        lineage: [],
      }),
    ).toEqual([]);
  });
});
