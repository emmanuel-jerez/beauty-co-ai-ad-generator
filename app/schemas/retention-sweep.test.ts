import { describe, expect, it } from "vitest";

import { auditActionSchema, auditMetadataSchema } from "./audit";
import {
  RECONCILED_STORAGE_PREFIXES,
  RETENTION_AUDIT_ACTIONS,
  retentionAuditMetadataSchema,
} from "./retention-sweep";

const ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("retention and reconciliation audit vocabulary", () => {
  it("reconciles exactly the two generated-material prefixes", () => {
    expect([...RECONCILED_STORAGE_PREFIXES]).toEqual(["generated", "exports"]);
  });

  it("spells every action in the dotted lowercase namespace", () => {
    for (const action of Object.values(RETENTION_AUDIT_ACTIONS)) {
      expect(auditActionSchema.safeParse(action).success).toBe(true);
    }
  });

  it("gives every coverage that can end its own record", () => {
    // §13: the application must never claim coverage after deletion, so each
    // deletion has an action that says the coverage ended.
    expect(RETENTION_AUDIT_ACTIONS.fingerprintExpired).toBe(
      "generation.fingerprint.expired",
    );
    expect(RETENTION_AUDIT_ACTIONS.exactCopyHashExpired).toBe(
      "generation.exact_copy_hash.expired",
    );
    expect(RETENTION_AUDIT_ACTIONS.exactCopyCohortRetired).toBe(
      "generation.exact_copy_cohort.retired",
    );
    expect(RETENTION_AUDIT_ACTIONS.outputExpired).toBe(
      "generation.output.expired",
    );
  });

  it("carries identifiers and counts, never a pathname", () => {
    const metadata = retentionAuditMetadataSchema.parse({
      prefix: "generated",
      claimId: ID,
      fileCount: 12,
      missingCount: 0,
      orphanCount: 1,
      repairedCount: 1,
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      retentionAuditMetadataSchema.safeParse({
        ...metadata,
        pathnames: [`generated/${ID}/${ID}/${ID}.png`],
      }).success,
    ).toBe(false);
    expect(
      retentionAuditMetadataSchema.safeParse({ deletedCount: -1 }).success,
    ).toBe(false);
  });
});
