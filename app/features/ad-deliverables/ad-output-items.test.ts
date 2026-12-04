import { describe, expect, it } from "vitest";

import type { AdBriefContext } from "./ad-deliverables.types";
import {
  AD_OUTPUT_MODE_LABELS,
  adOutputModeExpectsCopy,
  adOutputModeExpectsImages,
  adPlacementNamed,
  filesForAdItem,
} from "./ad-output-items";

const brief: AdBriefContext = {
  deliverableKind: "tof_ad",
  outputMode: "image_and_copy",
  quantity: 2,
  placements: [
    { name: "Meta feed", pixelWidth: 1080, pixelHeight: 1350 },
    { name: "Story", aspectRatio: "9:16" },
  ],
  callToAction: "Shop now",
  requiredBadges: [],
  requiredClaims: [],
  prohibitedClaims: [],
};

describe("ad output items", () => {
  it("labels every output mode and says what each produces", () => {
    expect(AD_OUTPUT_MODE_LABELS).toEqual({
      copy_only: "Copy only",
      image_only: "Images only",
      image_and_copy: "Images and copy",
    });
    expect(adOutputModeExpectsImages("copy_only")).toBe(false);
    expect(adOutputModeExpectsImages("image_only")).toBe(true);
    expect(adOutputModeExpectsImages("image_and_copy")).toBe(true);
    expect(adOutputModeExpectsCopy("image_only")).toBe(false);
    expect(adOutputModeExpectsCopy("copy_only")).toBe(true);
    expect(adOutputModeExpectsCopy("image_and_copy")).toBe(true);
  });

  it("binds files to one item of one output only", () => {
    const files = [
      { id: "f1", generationOutputId: "out-2", itemIndex: 0 },
      { id: "f2", generationOutputId: "out-2", itemIndex: 1 },
      // A rejected attempt's persisted image: another output, same index.
      { id: "f3", generationOutputId: "out-1", itemIndex: 0 },
      { id: "f4", generationOutputId: "out-2", itemIndex: null },
    ];
    expect(filesForAdItem(files, "out-2", 0).map((file) => file.id)).toEqual([
      "f1",
    ]);
    expect(filesForAdItem(files, "out-2", 1).map((file) => file.id)).toEqual([
      "f2",
    ]);
    expect(filesForAdItem(files, "out-2", 2)).toEqual([]);
  });

  it("resolves an item's committed placement by name", () => {
    expect(adPlacementNamed(brief, "Story")).toEqual({
      name: "Story",
      aspectRatio: "9:16",
    });
    expect(adPlacementNamed(brief, "Unknown")).toBeUndefined();
    expect(adPlacementNamed(brief, undefined)).toBeUndefined();
  });
});
