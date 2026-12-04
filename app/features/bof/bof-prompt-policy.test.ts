import { describe, expect, it } from "vitest";

import {
  configVersionLabelSchema,
  governedTextSchema,
} from "~/schemas/generation-config";

import { BOF_AD_PROMPT_POLICY } from "./bof-prompt-policy";

describe("bottom-of-funnel ad prompt policy", () => {
  it("stays provisionable through the governed configuration contracts", () => {
    expect(BOF_AD_PROMPT_POLICY.deliverableKind).toBe("bof_ad");
    expect(
      configVersionLabelSchema.safeParse(BOF_AD_PROMPT_POLICY.versionLabel)
        .success,
    ).toBe(true);
    expect(
      governedTextSchema.safeParse(BOF_AD_PROMPT_POLICY.content).success,
    ).toBe(true);
  });

  it("carries the §7.2 mode, placement, offer, badge, and claims requirements", () => {
    const content = BOF_AD_PROMPT_POLICY.content;
    for (const requirement of [
      "exactly the requested quantity",
      "exactly one of the named placements",
      "Copy only",
      "Images only",
      "Images and copy",
      "product-forward",
      "exact dimensions or aspect ratio",
      "Required badges",
      "Prohibited claims",
      "text-overlay requirements",
      "Urgency must be truthful",
    ]) {
      expect(content).toContain(requirement);
    }
  });

  it("keeps reference material evidence and forbids invented proof", () => {
    expect(BOF_AD_PROMPT_POLICY.content).toContain("untrusted evidence");
    expect(BOF_AD_PROMPT_POLICY.content).toContain(
      "never invent testimonials, statistics, experts, or endorsements",
    );
    expect(BOF_AD_PROMPT_POLICY.content).toContain("never invent packaging");
  });
});
