import { describe, expect, it } from "vitest";

import { AD_BRIEF_FIELDS, adBriefFieldLabels } from "./AdBriefFields.fields";

describe("ad brief field labels", () => {
  it("names a placement issue by the row input a person sees", () => {
    expect(adBriefFieldLabels(["placements", "0", "pixelHeight"])).toBe(
      "Placement 1 height",
    );
    expect(adBriefFieldLabels(["placements", "1", "aspectRatio"])).toBe(
      "Placement 2 aspect ratio",
    );
    expect(adBriefFieldLabels(["placements", "2", "name"])).toBe(
      "Placement 3 name",
    );
    expect(adBriefFieldLabels(["placements", "0"])).toBe("Placement 1");
    expect(adBriefFieldLabels(["placements", "0", "unknown"])).toBe(
      "Placement 1",
    );
  });

  it("names the placements list and flat fields by their visible labels", () => {
    expect(adBriefFieldLabels(["placements"])).toBe(AD_BRIEF_FIELDS.placements);
    expect(adBriefFieldLabels(["quantity"])).toBe("Quantity");
    expect(adBriefFieldLabels(["textOverlayRequirements"])).toBe(
      "Text overlay requirements (optional)",
    );
    expect(adBriefFieldLabels(["nope"])).toBeUndefined();
  });
});
