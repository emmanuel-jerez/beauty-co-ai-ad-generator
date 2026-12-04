import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { TextDeliverableFormError } from "~/features/text-deliverables/form-values";

import { parseAdBriefForm } from "./ad-brief-form";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const placements = JSON.stringify([
  {
    name: "Meta feed",
    pixelWidth: 1080,
    pixelHeight: 1350,
    aspectRatio: "4:5",
  },
  { name: "Story", aspectRatio: "9:16" },
]);

describe("ad brief form mapping", () => {
  it("maps the complete §7.2 structured context onto the shared contract", () => {
    const brief = parseAdBriefForm(
      "tof_ad",
      form({
        outputMode: "image_and_copy",
        quantity: "2",
        placements,
        styleDirection: " Clean studio light ",
        layoutDirection: "Product left, copy right",
        offer: "20% off the starter kit",
        callToAction: "Shop now",
        requiredBadges: "Dermatologist reviewed",
        requiredClaims: "Supports the skin barrier\nFragrance free",
        prohibitedClaims: "Cures eczema",
        textOverlayRequirements: "Badge top-left, claim bottom",
      }),
    );
    expect(brief).toEqual({
      deliverableKind: "tof_ad",
      outputMode: "image_and_copy",
      quantity: 2,
      placements: [
        {
          name: "Meta feed",
          pixelWidth: 1080,
          pixelHeight: 1350,
          aspectRatio: "4:5",
        },
        { name: "Story", aspectRatio: "9:16" },
      ],
      styleDirection: "Clean studio light",
      layoutDirection: "Product left, copy right",
      offer: "20% off the starter kit",
      callToAction: "Shop now",
      requiredBadges: ["Dermatologist reviewed"],
      requiredClaims: ["Supports the skin barrier", "Fragrance free"],
      prohibitedClaims: ["Cures eczema"],
      textOverlayRequirements: "Badge top-left, claim bottom",
    });
  });

  it("produces the requested ad kind and omits absent optional fields", () => {
    const brief = parseAdBriefForm(
      "bof_ad",
      form({
        outputMode: "copy_only",
        quantity: "1",
        placements: JSON.stringify([{ name: "Square", aspectRatio: "1:1" }]),
        offer: "  ",
        callToAction: "Buy the bundle",
      }),
    );
    expect(brief).toEqual({
      deliverableKind: "bof_ad",
      outputMode: "copy_only",
      quantity: 1,
      placements: [{ name: "Square", aspectRatio: "1:1" }],
      callToAction: "Buy the bundle",
      requiredBadges: [],
      requiredClaims: [],
      prohibitedClaims: [],
    });
    expect("offer" in brief).toBe(false);
    expect("styleDirection" in brief).toBe(false);
  });

  it("refuses a missing quantity, mode, CTA, or placements JSON as authored field feedback", () => {
    const base = {
      outputMode: "copy_only",
      quantity: "1",
      placements,
      callToAction: "Shop now",
    };
    const { quantity: _quantity, ...withoutQuantity } = base;
    expect(() => parseAdBriefForm("tof_ad", form(withoutQuantity))).toThrow(
      "quantity is required",
    );
    const { outputMode: _mode, ...withoutMode } = base;
    expect(() => parseAdBriefForm("tof_ad", form(withoutMode))).toThrow(
      TextDeliverableFormError,
    );
    const { callToAction: _cta, ...withoutCta } = base;
    expect(() => parseAdBriefForm("tof_ad", form(withoutCta))).toThrow(
      TextDeliverableFormError,
    );
    expect(() =>
      parseAdBriefForm("tof_ad", form({ ...base, placements: "{" })),
    ).toThrow("placements must be valid JSON");
    expect(() =>
      parseAdBriefForm("tof_ad", form({ ...base, quantity: "1.5" })),
    ).toThrow("quantity must be a whole number");
  });

  it("delegates placement, quantity, and mode bounds to the shared schema", () => {
    const base = {
      outputMode: "image_only",
      quantity: "1",
      placements,
      callToAction: "Shop now",
    };
    // An unpaired dimension, a mismatched ratio, a duplicate name, an unknown
    // mode, and a quantity beyond the capability ceiling are all the schema's
    // refusals, not this mapping's.
    expect(() =>
      parseAdBriefForm(
        "tof_ad",
        form({
          ...base,
          placements: JSON.stringify([{ name: "Feed", pixelWidth: 1080 }]),
        }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      parseAdBriefForm(
        "tof_ad",
        form({
          ...base,
          placements: JSON.stringify([
            {
              name: "Feed",
              pixelWidth: 1080,
              pixelHeight: 1080,
              aspectRatio: "4:5",
            },
          ]),
        }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      parseAdBriefForm(
        "tof_ad",
        form({
          ...base,
          placements: JSON.stringify([
            { name: "Feed", aspectRatio: "1:1" },
            { name: "Feed", aspectRatio: "4:5" },
          ]),
        }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      parseAdBriefForm("tof_ad", form({ ...base, outputMode: "video" })),
    ).toThrow(ZodError);
    expect(() =>
      parseAdBriefForm("tof_ad", form({ ...base, quantity: "41" })),
    ).toThrow(ZodError);
    expect(() =>
      parseAdBriefForm("tof_ad", form({ ...base, placements: "[]" })),
    ).toThrow(ZodError);
  });
});
