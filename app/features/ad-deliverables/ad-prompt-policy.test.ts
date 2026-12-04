import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { validatedAdPromptPolicy } from "./ad-prompt-policy";

describe("ad prompt policy validation", () => {
  it("accepts a policy the governed configuration contracts can hold", () => {
    const policy = validatedAdPromptPolicy({
      deliverableKind: "tof_ad",
      templateName: "Top-of-funnel ad",
      versionLabel: "v1",
      content: "Write governed awareness-stage ads.",
    });
    expect(policy.deliverableKind).toBe("tof_ad");
    expect(policy.versionLabel).toBe("v1");
  });

  it("fails at module load for an unprovisionable version label or body", () => {
    expect(() =>
      validatedAdPromptPolicy({
        deliverableKind: "bof_ad",
        templateName: "Bottom-of-funnel ad",
        versionLabel: "Version One",
        content: "x",
      }),
    ).toThrow(ZodError);
    expect(() =>
      validatedAdPromptPolicy({
        deliverableKind: "bof_ad",
        templateName: "Bottom-of-funnel ad",
        versionLabel: "v1",
        content: "   ",
      }),
    ).toThrow(ZodError);
  });
});
