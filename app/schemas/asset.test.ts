import { describe, expect, it } from "vitest";

import {
  ASSET_ORIGINAL_FILENAME_MAX_LENGTH,
  ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
  ASSET_PROCESSING_REQUESTED_EVENT_TYPE,
  ASSET_PROCESSING_STATUSES,
  ASSET_PROCESSING_TRANSITIONS,
  ASSET_PURPOSES,
  ASSET_REFERENCE_STATUSES,
  ASSET_REFERENCE_TRANSITIONS,
  assetOriginalFilenameSchema,
  assetGovernanceSubmissionSchema,
  assetProjectionAbsenceRequestedPayloadSchema,
  assetProcessingRequestedPayloadSchema,
  canTransitionAssetProcessingStatus,
  canTransitionAssetReferenceStatus,
  sha256ChecksumSchema,
  TERMINAL_ASSET_PROCESSING_STATUSES,
  TERMINAL_ASSET_REFERENCE_STATUSES,
} from "./asset";
import { outboxEventTypeSchema } from "./outbox";
import { uploadableAssetPurposeSchema } from "./storage";

describe("asset purpose vocabulary", () => {
  it("is the Library candidate and the temporary workflow input", () => {
    expect([...ASSET_PURPOSES]).toEqual([
      "library_reference",
      "workflow_input",
    ]);
  });

  it("admits both governed source kinds at the upload boundary", () => {
    expect(
      uploadableAssetPurposeSchema.safeParse("library_reference").success,
    ).toBe(true);
    expect(
      uploadableAssetPurposeSchema.safeParse("workflow_input").success,
    ).toBe(true);
    for (const purpose of uploadableAssetPurposeSchema.options) {
      expect(ASSET_PURPOSES).toContain(purpose);
    }
  });
});

describe("processing status vocabulary", () => {
  it("is the five states invariant 3 names, in pipeline order", () => {
    expect([...ASSET_PROCESSING_STATUSES]).toEqual([
      "uploading",
      "quarantined",
      "processing",
      "ready",
      "rejected",
    ]);
  });

  it("marks exactly the two states the pipeline never leaves", () => {
    expect([...TERMINAL_ASSET_PROCESSING_STATUSES]).toEqual([
      "ready",
      "rejected",
    ]);
  });
});

describe("processing transitions", () => {
  it("moves forward through the §10 pipeline", () => {
    expect(canTransitionAssetProcessingStatus("uploading", "quarantined")).toBe(
      true,
    );
    expect(
      canTransitionAssetProcessingStatus("quarantined", "processing"),
    ).toBe(true);
    expect(canTransitionAssetProcessingStatus("processing", "ready")).toBe(
      true,
    );
  });

  it("reaches ready only through processing", () => {
    const readyFrom = ASSET_PROCESSING_STATUSES.filter((from) =>
      ASSET_PROCESSING_TRANSITIONS[from].includes("ready"),
    );

    expect(readyFrom).toEqual(["processing"]);
  });

  it("reaches rejected from every non-terminal state", () => {
    for (const from of ASSET_PROCESSING_STATUSES) {
      const terminal = TERMINAL_ASSET_PROCESSING_STATUSES.includes(from);

      expect(
        canTransitionAssetProcessingStatus(from, "rejected"),
        `${from} → rejected`,
      ).toBe(!terminal);
    }
  });

  it("never leaves a terminal state", () => {
    for (const from of TERMINAL_ASSET_PROCESSING_STATUSES) {
      expect(ASSET_PROCESSING_TRANSITIONS[from]).toEqual([]);
    }
  });

  it("never moves backward", () => {
    for (const from of ASSET_PROCESSING_STATUSES) {
      for (const to of ASSET_PROCESSING_TRANSITIONS[from]) {
        expect(
          ASSET_PROCESSING_STATUSES.indexOf(to),
          `${from} → ${to}`,
        ).toBeGreaterThan(ASSET_PROCESSING_STATUSES.indexOf(from));
      }
    }
  });
});

describe("reference status vocabulary", () => {
  it("is the five §13 states", () => {
    expect([...ASSET_REFERENCE_STATUSES]).toEqual([
      "none",
      "candidate",
      "approved",
      "rejected",
      "superseded",
    ]);
  });

  it("marks exactly the two states no review revisits", () => {
    expect([...TERMINAL_ASSET_REFERENCE_STATUSES]).toEqual([
      "rejected",
      "superseded",
    ]);
  });
});

describe("reference transitions", () => {
  it("admits an asset only through explicit candidacy and approval", () => {
    // Invariant 2: nothing reaches `approved` except a `candidate` a human
    // decided on — no path skips the review step.
    const approvedFrom = ASSET_REFERENCE_STATUSES.filter((from) =>
      ASSET_REFERENCE_TRANSITIONS[from].includes("approved"),
    );

    expect(approvedFrom).toEqual(["candidate"]);
  });

  it("supersedes only what was approved", () => {
    const supersededFrom = ASSET_REFERENCE_STATUSES.filter((from) =>
      ASSET_REFERENCE_TRANSITIONS[from].includes("superseded"),
    );

    expect(supersededFrom).toEqual(["approved"]);
  });

  it("never leaves a terminal state", () => {
    for (const from of TERMINAL_ASSET_REFERENCE_STATUSES) {
      expect(ASSET_REFERENCE_TRANSITIONS[from]).toEqual([]);
    }
  });

  it("never returns to none", () => {
    for (const from of ASSET_REFERENCE_STATUSES) {
      expect(
        canTransitionAssetReferenceStatus(from, "none"),
        `${from} → none`,
      ).toBe(false);
    }
  });
});

describe("checksum of record", () => {
  it("accepts a lowercase hex SHA-256", () => {
    const digest = "a".repeat(64);

    expect(sha256ChecksumSchema.parse(digest)).toBe(digest);
  });

  it("rejects uppercase hex, which would break equality comparisons", () => {
    expect(sha256ChecksumSchema.safeParse("A".repeat(64)).success).toBe(false);
  });

  it("rejects any other length", () => {
    expect(sha256ChecksumSchema.safeParse("a".repeat(63)).success).toBe(false);
    expect(sha256ChecksumSchema.safeParse("a".repeat(65)).success).toBe(false);
  });

  it("rejects a multipart ETag, which is not a content hash", () => {
    // The exact confusion D-8 exists to prevent: a composite `<md5>-N`.
    expect(sha256ChecksumSchema.safeParse(`${"a".repeat(32)}-3`).success).toBe(
      false,
    );
  });
});

describe("original filename", () => {
  it("trims and accepts an ordinary filename", () => {
    expect(assetOriginalFilenameSchema.parse(" brand-shot.png ")).toBe(
      "brand-shot.png",
    );
  });

  it("rejects a blank name", () => {
    expect(assetOriginalFilenameSchema.safeParse("   ").success).toBe(false);
  });

  it("rejects a name longer than any real filesystem allows", () => {
    const oversized = "f".repeat(ASSET_ORIGINAL_FILENAME_MAX_LENGTH + 1);

    expect(assetOriginalFilenameSchema.safeParse(oversized).success).toBe(
      false,
    );
  });
});

describe("processing-requested outbox contract", () => {
  it("uses a legal outbox event type", () => {
    expect(
      outboxEventTypeSchema.safeParse(ASSET_PROCESSING_REQUESTED_EVENT_TYPE)
        .success,
    ).toBe(true);
  });

  it("carries a reference to the asset and nothing else", () => {
    const assetId = "11111111-1111-4111-8111-111111111111";

    expect(assetProcessingRequestedPayloadSchema.parse({ assetId })).toEqual({
      assetId,
    });
    expect(
      assetProcessingRequestedPayloadSchema.safeParse({ assetId: "not-a-uuid" })
        .success,
    ).toBe(false);
    expect(assetProcessingRequestedPayloadSchema.safeParse({}).success).toBe(
      false,
    );
  });
});

describe("Library governance submission", () => {
  const assetId = "11111111-1111-4111-8111-111111111111";
  const replacementAssetId = "22222222-2222-4222-8222-222222222222";

  it("trims a required removal reason", () => {
    expect(
      assetGovernanceSubmissionSchema.parse({
        action: "remove-reference",
        assetId,
        reason: "  Legal guidance expired.  ",
      }),
    ).toEqual({
      action: "remove-reference",
      assetId,
      reason: "Legal guidance expired.",
    });
  });

  it("requires a distinct replacement for supersession", () => {
    expect(
      assetGovernanceSubmissionSchema.parse({
        action: "supersede-reference",
        assetId,
        replacementAssetId,
        reason: "New packaging is authoritative.",
      }),
    ).toMatchObject({ replacementAssetId });
    expect(
      assetGovernanceSubmissionSchema.safeParse({
        action: "supersede-reference",
        assetId,
        replacementAssetId: assetId,
        reason: "No actual replacement.",
      }).success,
    ).toBe(false);
  });

  it("rejects missing governance reasons", () => {
    expect(
      assetGovernanceSubmissionSchema.safeParse({
        action: "remove-reference",
        assetId,
        reason: "   ",
      }).success,
    ).toBe(false);
  });
});

describe("projection-absence outbox contract", () => {
  it("uses a legal event type and carries only the source asset id", () => {
    const assetId = "11111111-1111-4111-8111-111111111111";

    expect(
      outboxEventTypeSchema.safeParse(
        ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
      ).success,
    ).toBe(true);
    expect(
      assetProjectionAbsenceRequestedPayloadSchema.parse({ assetId }),
    ).toEqual({ assetId });
  });
});
