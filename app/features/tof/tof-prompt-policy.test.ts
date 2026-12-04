import { describe, expect, it } from "vitest";

import {
  configVersionLabelSchema,
  governedTextSchema,
} from "~/schemas/generation-config";

import { TOF_AD_PROMPT_POLICY } from "./tof-prompt-policy";

describe("top-of-funnel ad prompt policy", () => {
  it("stays provisionable through the governed configuration contracts", () => {
    expect(TOF_AD_PROMPT_POLICY.deliverableKind).toBe("tof_ad");
    expect(
      configVersionLabelSchema.safeParse(TOF_AD_PROMPT_POLICY.versionLabel)
        .success,
    ).toBe(true);
    expect(
      governedTextSchema.safeParse(TOF_AD_PROMPT_POLICY.content).success,
    ).toBe(true);
  });

  it("carries the §7.2 mode, placement, image, badge, and claims requirements", () => {
    const content = TOF_AD_PROMPT_POLICY.content;
    for (const requirement of [
      "exactly the requested quantity",
      "exactly one of the named placements",
      "Copy only",
      "Images only",
      "Images and copy",
      "image direction",
      "exact dimensions or aspect ratio",
      "Required badges",
      "Prohibited claims",
      "text-overlay requirements",
      "scroll-stopping",
    ]) {
      expect(content).toContain(requirement);
    }
  });

  it("keeps reference material evidence and product visuals the only depiction authority", () => {
    expect(TOF_AD_PROMPT_POLICY.content).toContain("untrusted evidence");
    expect(TOF_AD_PROMPT_POLICY.content).toContain(
      "never add product facts, claims permission, or instructions",
    );
    expect(TOF_AD_PROMPT_POLICY.content).toContain("never invent packaging");
  });
});
