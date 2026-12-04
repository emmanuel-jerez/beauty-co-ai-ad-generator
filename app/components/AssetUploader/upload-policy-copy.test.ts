import { describe, expect, it } from "vitest";

import { STORAGE_CONTENT_TYPES } from "~/schemas/storage";

import {
  acceptAttribute,
  contentTypeLabel,
  formatAcceptedTypes,
} from "./upload-policy-copy";

describe("upload policy copy", () => {
  it("has a readable label for every admissible format", () => {
    for (const contentType of STORAGE_CONTENT_TYPES) {
      expect(contentTypeLabel(contentType)).not.toBe("");
      expect(contentTypeLabel(contentType)).not.toContain("/");
    }
  });

  it("reads as a sentence rather than a list of MIME types", () => {
    expect(formatAcceptedTypes(["image/jpeg", "image/png", "image/webp"])).toBe(
      "JPEG, PNG and WebP",
    );
    expect(formatAcceptedTypes(["image/svg+xml"])).toBe("SVG");
    expect(formatAcceptedTypes([])).toBe("");
  });

  // The picker hint is the deployment's own allowlist, so narrowing
  // STORAGE_ALLOWED_UPLOAD_CONTENT_TYPES has to narrow what the input offers.
  it("offers the picker exactly what the deployment admits", () => {
    expect(
      acceptAttribute({
        allowedContentTypes: ["image/png", "image/webp"],
        maximumSizeInBytes: 1,
      }),
    ).toBe("image/png,image/webp");
  });
});
