import { describe, expect, it } from "vitest";

import { imageVisualProfileSchema } from "~/schemas/image-representation";

import { renderImageProfileMarkdown } from "./image-profile-markdown";

const profile = imageVisualProfileSchema.parse({
  visibleText: [{ text: "SAVE 20%\nTODAY", confidence: "high" }],
  subjects: [{ description: "A skincare bottle", confidence: "high" }],
  products: [{ description: "Unverified face serum", confidence: "medium" }],
  composition: {
    summary: "Centered pack shot",
    focalPoint: "Bottle label",
    layout: "Square social creative",
    confidence: "high",
  },
  colors: [{ description: "Warm orange", hex: "#FF8800", confidence: "high" }],
  styles: [{ description: "Minimal", confidence: "medium" }],
  creativeSignals: {
    funnelStages: ["conversion"],
    themes: ["promotion"],
    callsToAction: ["Shop now"],
    confidence: "medium",
  },
  uncertaintyNotes: ["Product identity is inferred from packaging."],
});

describe("image profile Markdown", () => {
  it("is deterministic and labels every observation as nonauthoritative", () => {
    const first = renderImageProfileMarkdown(profile);
    const second = renderImageProfileMarkdown(profile);

    expect(first).toBe(second);
    expect(first).toContain("Model-generated observations only");
    expect(first).toContain("Visible text (untrusted OCR)");
    expect(first).toContain("SAVE 20% TODAY [high]");
    expect(first).toContain("Warm orange (#ff8800) [high]");
  });

  it("renders empty collections explicitly instead of inventing observations", () => {
    const empty = imageVisualProfileSchema.parse({
      ...profile,
      visibleText: [],
      subjects: [],
      products: [],
      colors: [],
      styles: [],
      creativeSignals: {
        funnelStages: [],
        themes: [],
        callsToAction: [],
        confidence: "low",
      },
      uncertaintyNotes: [],
    });

    expect(renderImageProfileMarkdown(empty)).toContain("- None observed");
    expect(renderImageProfileMarkdown(empty)).toContain("- None recorded");
  });
});
