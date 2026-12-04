import { describe, expect, it } from "vitest";

import { validatedPromptPolicy } from "./prompt-policy";

describe("text-deliverable prompt policy validation", () => {
  it("accepts a policy shaped like the governed configuration contracts", () => {
    const policy = validatedPromptPolicy({
      deliverableKind: "advertorial",
      templateName: "Advertorial narrative",
      versionLabel: "v1",
      content: "Write a governed narrative.",
    });
    expect(policy.versionLabel).toBe("v1");
    expect(policy.content).toBe("Write a governed narrative.");
  });

  it("refuses a version label the configuration surface would refuse", () => {
    expect(() =>
      validatedPromptPolicy({
        deliverableKind: "advertorial",
        templateName: "Advertorial narrative",
        versionLabel: "V 1",
        content: "Write a governed narrative.",
      }),
    ).toThrow();
  });

  it("refuses content outside the governed text bounds", () => {
    expect(() =>
      validatedPromptPolicy({
        deliverableKind: "creator_brief",
        templateName: "Creator brief",
        versionLabel: "v1",
        content: "   ",
      }),
    ).toThrow();
    expect(() =>
      validatedPromptPolicy({
        deliverableKind: "creator_brief",
        templateName: "Creator brief",
        versionLabel: "v1",
        content: "x".repeat(5_001),
      }),
    ).toThrow();
  });
});
