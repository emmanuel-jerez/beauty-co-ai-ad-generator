import { describe, expect, it } from "vitest";

import { DECIDED_APPROVAL_STATUSES } from "./approval";
import { auditActionSchema, auditMetadataSchema } from "./audit";
import {
  CONCEPT_OUTCOMES,
  COOLDOWN_END_REASONS,
  cooldownAuditMetadataSchema,
  CREATIVE_MEMORY_AUDIT_ACTIONS,
  REUSE_REASON_MAX_LENGTH,
  reuseAuditMetadataSchema,
  reuseAuthorizationSubmissionSchema,
} from "./creative-memory";

const ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const OTHER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("concept outcomes", () => {
  it("is exactly the decided approval states, so a cooldown always follows a decision", () => {
    expect([...CONCEPT_OUTCOMES]).toEqual([...DECIDED_APPROVAL_STATUSES]);
  });

  it("names the two ways a cooldown stops being claimed", () => {
    // §13: a cooldown ends when its window elapses or when the fingerprint
    // that enforced it reaches retention first — never silently.
    expect([...COOLDOWN_END_REASONS]).toEqual([
      "cooldown_elapsed",
      "fingerprint_retention_ended",
    ]);
  });
});

describe("reuse authorization submissions", () => {
  it("binds one prior concept to one target run with an explicit exact-copy decision", () => {
    expect(
      reuseAuthorizationSubmissionSchema.parse({
        workflowId: ID,
        priorOutputId: OTHER_ID,
        permitsExactCopy: false,
        reason: "  Client asked for the spring angle again.  ",
      }),
    ).toEqual({
      workflowId: ID,
      priorOutputId: OTHER_ID,
      permitsExactCopy: false,
      reason: "Client asked for the spring angle again.",
    });
  });

  it("requires the exact-copy decision to be stated rather than defaulted", () => {
    expect(
      reuseAuthorizationSubmissionSchema.safeParse({
        workflowId: ID,
        priorOutputId: OTHER_ID,
        reason: "Client asked.",
      }).success,
    ).toBe(false);
  });

  it("requires a reason and bounds it", () => {
    expect(
      reuseAuthorizationSubmissionSchema.safeParse({
        workflowId: ID,
        priorOutputId: OTHER_ID,
        permitsExactCopy: true,
        reason: "   ",
      }).success,
    ).toBe(false);
    expect(
      reuseAuthorizationSubmissionSchema.safeParse({
        workflowId: ID,
        priorOutputId: OTHER_ID,
        permitsExactCopy: true,
        reason: "x".repeat(REUSE_REASON_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it("refuses a browser-supplied scope beside the authorization", () => {
    expect(
      reuseAuthorizationSubmissionSchema.safeParse({
        workflowId: ID,
        priorOutputId: OTHER_ID,
        permitsExactCopy: false,
        reason: "Client asked.",
        authorizedScope: "reviewer",
      }).success,
    ).toBe(false);
  });
});

describe("creative-memory audit vocabulary", () => {
  it("spells every action in the dotted lowercase namespace", () => {
    for (const action of Object.values(CREATIVE_MEMORY_AUDIT_ACTIONS)) {
      expect(auditActionSchema.safeParse(action).success).toBe(true);
    }
    expect(CREATIVE_MEMORY_AUDIT_ACTIONS.cooldownEnded).toBe(
      "generation.cooldown.ended",
    );
  });

  it("records a cooldown's enforcing fingerprint and window, inside the safe-metadata rules", () => {
    const metadata = cooldownAuditMetadataSchema.parse({
      cooldownId: ID,
      approvalId: ID,
      outputId: ID,
      fingerprintId: OTHER_ID,
      policyId: OTHER_ID,
      outcome: "rejected",
      cooldownUntil: "2026-12-01T00:00:00.000Z",
      truncatedToFingerprintExpiry: true,
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      cooldownAuditMetadataSchema.safeParse({
        ...metadata,
        endReason: "fingerprint_retention_ended",
      }).success,
    ).toBe(true);
    expect(
      cooldownAuditMetadataSchema.safeParse({
        ...metadata,
        embedding: [0.1, 0.2],
      }).success,
    ).toBe(false);
  });

  it("records reuse by identifiers and the exact-copy flag only", () => {
    const metadata = reuseAuditMetadataSchema.parse({
      reuseId: ID,
      workflowId: ID,
      priorOutputId: OTHER_ID,
      permitsExactCopy: true,
      consumedByAttemptId: OTHER_ID,
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      reuseAuditMetadataSchema.safeParse({ ...metadata, reason: "because" })
        .success,
    ).toBe(false);
    // The safe-metadata rule would refuse the natural spelling of the row's
    // key; the vocabulary must not hand writers a key the recorder rejects.
    expect(
      auditMetadataSchema.safeParse({ reuseAuthorizationId: ID }).success,
    ).toBe(false);
  });
});
