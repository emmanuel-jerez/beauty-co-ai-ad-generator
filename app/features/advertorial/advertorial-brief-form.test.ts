import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { TextDeliverableFormError } from "~/features/text-deliverables/form-values";

import { parseAdvertorialBriefForm } from "./advertorial-brief-form";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe("advertorial brief form mapping", () => {
  it("maps the complete §7.1 structured context onto the shared contract", () => {
    const brief = parseAdvertorialBriefForm(
      form({
        angle: " The barrier story ",
        offer: "20% off the starter kit",
        structure: "Problem, discovery, evidence, resolution",
        targetWordCount: "900",
        supportingClaims: "Supports the skin barrier\nDermatologist reviewed",
        restrictions: "No medical outcomes\nNo competitor names",
      }),
    );
    expect(brief).toEqual({
      deliverableKind: "advertorial",
      angle: "The barrier story",
      offer: "20% off the starter kit",
      structure: "Problem, discovery, evidence, resolution",
      targetWordCount: 900,
      supportingClaims: ["Supports the skin barrier", "Dermatologist reviewed"],
      restrictions: ["No medical outcomes", "No competitor names"],
    });
  });

  it("omits absent optional fields instead of submitting empty strings", () => {
    const brief = parseAdvertorialBriefForm(
      form({ angle: "A clear angle", offer: "  " }),
    );
    expect(brief).toEqual({
      deliverableKind: "advertorial",
      angle: "A clear angle",
      supportingClaims: [],
      restrictions: [],
    });
    expect("offer" in brief).toBe(false);
    expect("targetWordCount" in brief).toBe(false);
  });

  it("refuses a missing angle as authored field feedback", () => {
    expect(() => parseAdvertorialBriefForm(form({}))).toThrow(
      TextDeliverableFormError,
    );
  });

  it("delegates bounds to the shared schema", () => {
    expect(() =>
      parseAdvertorialBriefForm(
        form({ angle: "A clear angle", targetWordCount: "10" }),
      ),
    ).toThrow(ZodError);
    expect(() =>
      parseAdvertorialBriefForm(form({ angle: "x".repeat(501) })),
    ).toThrow(ZodError);
  });
});
