import { describe, expect, it } from "vitest";

import {
  APPROVAL_AUDIT_ACTIONS,
  APPROVAL_FEEDBACK_MAX_LENGTH,
  APPROVAL_STATUSES,
  approvalAuditMetadataSchema,
  approvalDecisionSubmissionSchema,
  approvalRequestSubmissionSchema,
  canTransitionApprovalStatus,
  DECIDED_APPROVAL_STATUSES,
} from "./approval";
import { auditActionSchema, auditMetadataSchema } from "./audit";

const OUTPUT_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const APPROVAL_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("approval lifecycle", () => {
  it("is one open state and two decided states", () => {
    expect([...APPROVAL_STATUSES]).toEqual([
      "requested",
      "approved",
      "rejected",
    ]);
    expect([...DECIDED_APPROVAL_STATUSES]).toEqual(["approved", "rejected"]);
  });

  it("moves forward only: a decision about a version is final", () => {
    expect(canTransitionApprovalStatus("requested", "approved")).toBe(true);
    expect(canTransitionApprovalStatus("requested", "rejected")).toBe(true);
    expect(canTransitionApprovalStatus("approved", "rejected")).toBe(false);
    expect(canTransitionApprovalStatus("rejected", "approved")).toBe(false);
    expect(canTransitionApprovalStatus("approved", "requested")).toBe(false);
  });
});

describe("approval submissions", () => {
  it("accepts a request naming only the output version", () => {
    expect(
      approvalRequestSubmissionSchema.parse({ outputId: OUTPUT_ID }),
    ).toEqual({ outputId: OUTPUT_ID });
  });

  it("refuses browser-supplied authority or state beside the request", () => {
    expect(
      approvalRequestSubmissionSchema.safeParse({
        outputId: OUTPUT_ID,
        status: "approved",
      }).success,
    ).toBe(false);
  });

  it("lets an approval carry optional feedback", () => {
    expect(
      approvalDecisionSubmissionSchema.parse({
        decision: "approve",
        approvalId: APPROVAL_ID,
      }),
    ).toEqual({ decision: "approve", approvalId: APPROVAL_ID });
    expect(
      approvalDecisionSubmissionSchema.parse({
        decision: "approve",
        approvalId: APPROVAL_ID,
        feedback: "  ship it  ",
      }).feedback,
    ).toBe("ship it");
  });

  it("requires a rejection to say why", () => {
    expect(
      approvalDecisionSubmissionSchema.safeParse({
        decision: "reject",
        approvalId: APPROVAL_ID,
      }).success,
    ).toBe(false);
    expect(
      approvalDecisionSubmissionSchema.safeParse({
        decision: "reject",
        approvalId: APPROVAL_ID,
        feedback: "   ",
      }).success,
    ).toBe(false);
    expect(
      approvalDecisionSubmissionSchema.parse({
        decision: "reject",
        approvalId: APPROVAL_ID,
        feedback: "The headline overclaims.",
      }).feedback,
    ).toBe("The headline overclaims.");
  });

  it("bounds feedback so it stays a note rather than a document", () => {
    expect(
      approvalDecisionSubmissionSchema.safeParse({
        decision: "reject",
        approvalId: APPROVAL_ID,
        feedback: "x".repeat(APPROVAL_FEEDBACK_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });
});

describe("approval audit vocabulary", () => {
  it("spells every action in the dotted lowercase namespace", () => {
    for (const action of Object.values(APPROVAL_AUDIT_ACTIONS)) {
      expect(auditActionSchema.safeParse(action).success).toBe(true);
      expect(action.startsWith("generation.approval.")).toBe(true);
    }
  });

  it("carries identifiers only, inside the safe-metadata rules", () => {
    const metadata = approvalAuditMetadataSchema.parse({
      approvalId: APPROVAL_ID,
      outputId: OUTPUT_ID,
      workflowId: OUTPUT_ID,
      versionNumber: 2,
      deliverableKind: "advertorial",
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    // The feedback lives on the approval row; the history names the row.
    expect(
      approvalAuditMetadataSchema.safeParse({
        ...metadata,
        feedback: "The headline overclaims.",
      }).success,
    ).toBe(false);
  });
});
