import { describe, expect, it } from "vitest";

import { GENERATION_MAX_ITEMS_PER_REQUEST } from "~/schemas/generation";

import { adEvaluationPolicy } from "./ad-evaluation";
import { adQuantityCeiling } from "./ad-quantity";

describe("ad quantity ceiling", () => {
  it("reads the single active policy's item ceiling", () => {
    expect(adQuantityCeiling([adEvaluationPolicy])).toBe(10);
    expect(
      adQuantityCeiling([
        { ...adEvaluationPolicy, quantity: { maximumItemsPerRequest: 40 } },
      ]),
    ).toBe(GENERATION_MAX_ITEMS_PER_REQUEST);
  });

  it("falls back to the capability ceiling without exactly one valid policy", () => {
    expect(adQuantityCeiling([])).toBe(GENERATION_MAX_ITEMS_PER_REQUEST);
    expect(adQuantityCeiling([adEvaluationPolicy, adEvaluationPolicy])).toBe(
      GENERATION_MAX_ITEMS_PER_REQUEST,
    );
    expect(adQuantityCeiling([{ quantity: "many" }])).toBe(
      GENERATION_MAX_ITEMS_PER_REQUEST,
    );
  });
});
