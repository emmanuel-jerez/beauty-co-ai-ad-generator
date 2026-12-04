import { describe, expect, it } from "vitest";

import {
  GENERATION_SOURCE_KINDS,
  GENERATION_SOURCE_PURPOSES,
} from "~/schemas/generation";

import {
  searchMatchLabel,
  sourceKindLabel,
  sourcePurposeLabel,
  uploadStatusLabel,
} from "./source-copy";

describe("source copy", () => {
  it("gives every schema purpose and kind a human label without underscores", () => {
    for (const purpose of GENERATION_SOURCE_PURPOSES) {
      expect(sourcePurposeLabel(purpose)).not.toMatch(/_/u);
    }
    for (const kind of GENERATION_SOURCE_KINDS) {
      expect(sourceKindLabel(kind)).not.toMatch(/_/u);
    }
    expect(sourcePurposeLabel("benchmark_reference")).toBe(
      "Benchmark reference",
    );
    expect(sourcePurposeLabel("product_visual")).toBe("Product visual");
    expect(sourceKindLabel("workflow_input")).toBe("Temporary upload");
  });

  it("spells a temporary upload's state the way the Library does", () => {
    expect(uploadStatusLabel("processing")).toBe("Processing");
    expect(uploadStatusLabel("ready")).toBe("Ready");
    expect(uploadStatusLabel("mystery")).toBe("mystery");
  });

  it("rounds a search score into a match percentage and omits a missing one", () => {
    expect(searchMatchLabel(0.914)).toBe("91% match");
    expect(searchMatchLabel(null)).toBeUndefined();
    expect(searchMatchLabel(undefined)).toBeUndefined();
  });
});
