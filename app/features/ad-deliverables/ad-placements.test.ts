import { describe, expect, it } from "vitest";

import {
  describeAdPlacement,
  EMPTY_PLACEMENT_DRAFT,
  placementDraftsToSubmission,
} from "./ad-placements";

describe("placement drafts", () => {
  it("submits exactly what was typed, omitting blank dimensions", () => {
    expect(
      placementDraftsToSubmission([
        {
          name: " Meta feed ",
          pixelWidth: "1080",
          pixelHeight: "1350",
          aspectRatio: " 4:5 ",
        },
        { ...EMPTY_PLACEMENT_DRAFT, name: "Story", aspectRatio: "9:16" },
        { ...EMPTY_PLACEMENT_DRAFT, name: "Half", pixelWidth: "1080" },
      ]),
    ).toEqual([
      {
        name: "Meta feed",
        pixelWidth: 1080,
        pixelHeight: 1350,
        aspectRatio: "4:5",
      },
      { name: "Story", aspectRatio: "9:16" },
      { name: "Half", pixelWidth: 1080 },
    ]);
  });

  it("never repairs an unparseable number: it reaches the schema as null", () => {
    const submission = placementDraftsToSubmission([
      { ...EMPTY_PLACEMENT_DRAFT, name: "Feed", pixelWidth: "wide" },
    ]);
    expect(JSON.parse(JSON.stringify(submission))).toEqual([
      { name: "Feed", pixelWidth: null },
    ]);
  });

  it("describes a placement the way a person reads it", () => {
    expect(
      describeAdPlacement({
        name: "Meta feed",
        pixelWidth: 1080,
        pixelHeight: 1350,
        aspectRatio: "4:5",
      }),
    ).toBe("Meta feed · 1080×1350 px · 4:5");
    expect(describeAdPlacement({ name: "Story", aspectRatio: "9:16" })).toBe(
      "Story · 9:16",
    );
    expect(describeAdPlacement({ name: "Anywhere" })).toBe("Anywhere");
  });
});
