import { describe, expect, it } from "vitest";

import { auditActionSchema, auditMetadataSchema } from "./audit";
import {
  PROMOTION_AUDIT_ACTIONS,
  PROMOTION_REASON_MAX_LENGTH,
  promotionAuditMetadataSchema,
  promotionSubmissionSchema,
} from "./promotion";

const OUTPUT_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("promotion submissions", () => {
  it("names the version and requires a reason", () => {
    expect(
      promotionSubmissionSchema.parse({
        outputId: OUTPUT_ID,
        reason: "  Approved hero image for the autumn line.  ",
      }),
    ).toEqual({
      outputId: OUTPUT_ID,
      reason: "Approved hero image for the autumn line.",
    });
    expect(
      promotionSubmissionSchema.safeParse({ outputId: OUTPUT_ID, reason: " " })
        .success,
    ).toBe(false);
    expect(
      promotionSubmissionSchema.safeParse({
        outputId: OUTPUT_ID,
        reason: "x".repeat(PROMOTION_REASON_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it("refuses browser-supplied retention or approval state", () => {
    // Promotion is the only writer of permanence, and it decides from the
    // database, not from the form (invariants 1 and 2).
    expect(
      promotionSubmissionSchema.safeParse({
        outputId: OUTPUT_ID,
        reason: "Approved.",
        retentionClass: "permanent",
      }).success,
    ).toBe(false);
  });
});

describe("promotion audit vocabulary", () => {
  it("spells the §13 transition in the dotted lowercase namespace", () => {
    expect(
      auditActionSchema.safeParse(PROMOTION_AUDIT_ACTIONS.promoted).success,
    ).toBe(true);
    expect(PROMOTION_AUDIT_ACTIONS.promoted).toBe("generation.output.promoted");
  });

  it("names the version, its approval, and the assets it produced — identifiers only", () => {
    const metadata = promotionAuditMetadataSchema.parse({
      outputId: OUTPUT_ID,
      workflowId: OUTPUT_ID,
      versionNumber: 3,
      deliverableKind: "bof_ad",
      approvalId: OUTPUT_ID,
      assetIds: [OUTPUT_ID],
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      promotionAuditMetadataSchema.safeParse({
        ...metadata,
        pathnames: [`generated/${OUTPUT_ID}/x.png`],
      }).success,
    ).toBe(false);
  });
});
