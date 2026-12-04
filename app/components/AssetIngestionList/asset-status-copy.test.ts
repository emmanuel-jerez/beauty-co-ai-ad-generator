import { describe, expect, it } from "vitest";

import {
  ASSET_PROCESSING_STATUSES,
  ASSET_REFERENCE_STATUSES,
} from "~/schemas/asset";

import {
  getAssetStatusPresentation,
  PROCESSING_STATUS_LABELS,
  REFERENCE_STATUS_LABELS,
} from "./asset-status-copy";

describe("asset status copy", () => {
  // Product brief §10 requires the UI to expose the whole lifecycle. A status
  // the schema knows and this page cannot name would render as a blank badge.
  it("names every processing status the schema allows", () => {
    for (const status of ASSET_PROCESSING_STATUSES) {
      expect(PROCESSING_STATUS_LABELS[status]).not.toBe("");
    }
  });

  it("names every reference status the schema allows", () => {
    for (const status of ASSET_REFERENCE_STATUSES) {
      expect(REFERENCE_STATUS_LABELS[status]).not.toBe("");
    }
  });

  it("derives every ready presentation from the Library standing", () => {
    const labels = ASSET_REFERENCE_STATUSES.map(
      (status) => getAssetStatusPresentation("ready", status).label,
    );

    expect(labels).toEqual([
      "Ready",
      "Awaiting review",
      "Approved",
      "Declined",
      "Superseded",
    ]);
  });

  it("keeps file rejection distinct from a human decline", () => {
    expect(getAssetStatusPresentation("rejected", "none")).toMatchObject({
      label: "File rejected",
      explanation: expect.stringContaining("before it could be offered"),
    });
    expect(getAssetStatusPresentation("ready", "rejected")).toMatchObject({
      label: "Declined",
      explanation: expect.stringContaining("declined for the Library"),
    });
  });
});
