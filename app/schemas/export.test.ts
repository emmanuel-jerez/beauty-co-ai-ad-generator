import { describe, expect, it } from "vitest";

import { auditActionSchema, auditMetadataSchema } from "./audit";
import {
  canTransitionExportStatus,
  EXPORT_AUDIT_ACTIONS,
  EXPORT_STATUSES,
  exportAuditMetadataSchema,
  exportContentTypeSchema,
  exportFormatKeySchema,
  exportPathnameSchema,
  exportRequestSubmissionSchema,
  TERMINAL_EXPORT_STATUSES,
} from "./export";

const EXPORT_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const OTHER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("export lifecycle", () => {
  it("is a persisted intent, a verified package, or a safe failure", () => {
    expect([...EXPORT_STATUSES]).toEqual(["pending", "ready", "failed"]);
    expect([...TERMINAL_EXPORT_STATUSES]).toEqual(["ready", "failed"]);
  });

  it("builds a package once or not at all", () => {
    expect(canTransitionExportStatus("pending", "ready")).toBe(true);
    expect(canTransitionExportStatus("pending", "failed")).toBe(true);
    expect(canTransitionExportStatus("ready", "pending")).toBe(false);
    expect(canTransitionExportStatus("failed", "ready")).toBe(false);
  });
});

describe("export formats and pathnames", () => {
  it("accepts a lowercase format key naming a lane, not a file type", () => {
    expect(exportFormatKeySchema.parse("creative_package_zip")).toBe(
      "creative_package_zip",
    );
    expect(exportFormatKeySchema.safeParse("ZIP").success).toBe(false);
    expect(exportFormatKeySchema.safeParse("application/zip").success).toBe(
      false,
    );
    expect(exportFormatKeySchema.safeParse("").success).toBe(false);
  });

  it("pins a package to its own exports prefix", () => {
    expect(exportPathnameSchema.parse(`exports/${EXPORT_ID}/package.zip`)).toBe(
      `exports/${EXPORT_ID}/package.zip`,
    );
    expect(
      exportPathnameSchema.safeParse(`generated/${EXPORT_ID}/package.zip`)
        .success,
    ).toBe(false);
    expect(
      exportPathnameSchema.safeParse(`exports/${EXPORT_ID}/anything.zip`)
        .success,
    ).toBe(false);
    expect(
      exportPathnameSchema.safeParse(`exports/${EXPORT_ID}/package.zip/extra`)
        .success,
    ).toBe(false);
    expect(
      exportPathnameSchema.safeParse(`exports/not-a-uuid/package.zip`).success,
    ).toBe(false);
  });

  it("accepts a lowercase media type and nothing looser", () => {
    expect(exportContentTypeSchema.parse("application/zip")).toBe(
      "application/zip",
    );
    expect(
      exportContentTypeSchema.parse(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toContain("/");
    expect(exportContentTypeSchema.safeParse("Application/Zip").success).toBe(
      false,
    );
    expect(exportContentTypeSchema.safeParse("zip").success).toBe(false);
    expect(
      exportContentTypeSchema.safeParse("text/html; charset=utf-8").success,
    ).toBe(false);
  });
});

describe("export submissions", () => {
  it("names the version and the format lane, nothing else", () => {
    expect(
      exportRequestSubmissionSchema.parse({
        outputId: OTHER_ID,
        format: "creative_package_zip",
      }),
    ).toEqual({ outputId: OTHER_ID, format: "creative_package_zip" });
    expect(
      exportRequestSubmissionSchema.safeParse({
        outputId: OTHER_ID,
        format: "creative_package_zip",
        pathname: `exports/${EXPORT_ID}/package.zip`,
      }).success,
    ).toBe(false);
  });
});

describe("export audit vocabulary", () => {
  it("spells every action in the dotted lowercase namespace, downloads included", () => {
    for (const action of Object.values(EXPORT_AUDIT_ACTIONS)) {
      expect(auditActionSchema.safeParse(action).success).toBe(true);
    }
    expect(EXPORT_AUDIT_ACTIONS.downloaded).toBe(
      "generation.export.downloaded",
    );
  });

  it("carries identifiers, the format, and safe measurements, never a pathname", () => {
    const metadata = exportAuditMetadataSchema.parse({
      exportId: EXPORT_ID,
      outputId: OTHER_ID,
      workflowId: OTHER_ID,
      format: "creative_package_zip",
      formatVersion: "v1",
      sizeInBytes: 4_096,
      expiresAt: "2026-10-01T00:00:00.000Z",
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      exportAuditMetadataSchema.safeParse({
        ...metadata,
        pathname: `exports/${EXPORT_ID}/package.zip`,
      }).success,
    ).toBe(false);
    expect(
      exportAuditMetadataSchema.safeParse({
        ...metadata,
        errorCode: "Store Unavailable",
      }).success,
    ).toBe(false);
  });
});
