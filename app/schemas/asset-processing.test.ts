import { describe, expect, it } from "vitest";

import { ASSET_DERIVATIVE_KINDS } from "./asset";
import {
  ASSET_REJECTION_REASONS,
  REQUIRED_DERIVATIVE_KINDS,
  assetRejectionReason,
  sandboxFailureCodeSchema,
  sandboxProcessingReportSchema,
  type AssetRejectionReasonKey,
} from "./asset-processing";

const CHECKSUM = "a".repeat(64);

function processedReport(): Record<string, unknown> {
  return {
    outcome: "processed",
    format: "png",
    checksumSha256: CHECKSUM,
    pixelWidth: 1200,
    pixelHeight: 800,
    sizeInBytes: 54_321,
    derivatives: [
      {
        kind: "preview",
        pixelWidth: 1200,
        pixelHeight: 800,
        sizeInBytes: 9_000,
        checksumSha256: "b".repeat(64),
      },
    ],
  };
}

describe("the sandbox processing report", () => {
  it("accepts a well-formed processed report", () => {
    const parsed = sandboxProcessingReportSchema.safeParse(processedReport());

    expect(parsed.success).toBe(true);
  });

  it("accepts every enumerated rejection, each carrying what it received", () => {
    for (const failure of sandboxFailureCodeSchema.options) {
      expect(
        sandboxProcessingReportSchema.safeParse({
          outcome: "rejected",
          failure,
          checksumSha256: CHECKSUM,
          // Zero is allowed on a rejection: "no bytes at all" is one of them.
          sizeInBytes: failure === "empty" ? 0 : 1_024,
        }).success,
      ).toBe(true);
    }
  });

  it("refuses a rejection that does not say what it received", () => {
    // Without the checksum there is no way to tell an unreadable file from one
    // that arrived short, and those two need opposite answers.
    expect(
      sandboxProcessingReportSchema.safeParse({
        outcome: "rejected",
        failure: "decode",
      }).success,
    ).toBe(false);
  });

  it("refuses an outcome it does not recognize", () => {
    expect(
      sandboxProcessingReportSchema.safeParse({ outcome: "maybe" }).success,
    ).toBe(false);
  });

  it("refuses a free-text failure, which is what keeps a file from writing prose", () => {
    expect(
      sandboxProcessingReportSchema.safeParse({
        outcome: "rejected",
        failure: "Error: /etc/passwd: Permission denied",
        checksumSha256: CHECKSUM,
        sizeInBytes: 1_024,
      }).success,
    ).toBe(false);
  });

  it("refuses a checksum that is not a SHA-256 digest", () => {
    expect(
      sandboxProcessingReportSchema.safeParse({
        ...processedReport(),
        checksumSha256: "not-a-digest",
      }).success,
    ).toBe(false);
  });

  it("refuses dimensions and sizes that are not positive", () => {
    for (const field of ["pixelWidth", "pixelHeight", "sizeInBytes"]) {
      expect(
        sandboxProcessingReportSchema.safeParse({
          ...processedReport(),
          [field]: 0,
        }).success,
      ).toBe(false);
    }
  });

  it("refuses a processed report with no renditions at all", () => {
    expect(
      sandboxProcessingReportSchema.safeParse({
        ...processedReport(),
        derivatives: [],
      }).success,
    ).toBe(false);
  });

  it("carries no path, so a report cannot name the file that gets read", () => {
    const parsed = sandboxProcessingReportSchema.parse(processedReport());

    expect(parsed.outcome).toBe("processed");
    if (parsed.outcome === "processed") {
      expect(parsed.derivatives[0]).not.toHaveProperty("path");
    }
  });
});

describe("rejection reasons", () => {
  it("has a recorded sentence for every failure the sandbox can report", () => {
    for (const failure of sandboxFailureCodeSchema.options) {
      // The sandbox's enumeration has to be a subset of the reasons this
      // application is willing to write down, or a decoder outcome would reach
      // the database with no sentence to record.
      const key: AssetRejectionReasonKey = failure;
      expect(assetRejectionReason(key).length).toBeGreaterThan(20);
    }
  });

  it("also covers the two refusals the application makes for itself", () => {
    expect(assetRejectionReason("contentTypeMismatch")).toContain("uploaded");
    expect(assetRejectionReason("formatNotAllowed")).toContain("accept");
  });

  it("does not claim a decode happened where none did", () => {
    // The only check that records this today runs before any sandbox exists, so
    // a sentence describing what the file "decoded as" would be false on the
    // one path that writes it.
    expect(assetRejectionReason("formatNotAllowed")).not.toContain("decoded");
  });

  it("reads as a sentence to the person who uploaded the file", () => {
    for (const reason of Object.values(ASSET_REJECTION_REASONS)) {
      expect(reason.endsWith(".")).toBe(true);
      // No template markers, no interpolation: every reason is a literal, so a
      // filename or a decoder message has no route into one.
      expect(reason).not.toContain("${");
      expect(reason).not.toContain("%s");
    }
  });
});

describe("the required renditions", () => {
  it("are exactly the derivative kinds the schema defines", () => {
    expect([...REQUIRED_DERIVATIVE_KINDS].sort()).toEqual(
      [...ASSET_DERIVATIVE_KINDS].sort(),
    );
  });
});
