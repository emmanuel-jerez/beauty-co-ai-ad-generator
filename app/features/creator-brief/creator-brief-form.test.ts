import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { TextDeliverableFormError } from "~/features/text-deliverables/form-values";

import { parseCreatorBriefForm } from "./creator-brief-form";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function completeForm(overrides: Record<string, string> = {}): FormData {
  return form({
    angle: "Morning routine reset",
    platform: "Instagram",
    targetDurationSeconds: "45",
    deliverableFormat: "Vertical video",
    deadlineAt: "2026-09-20T09:00:00.000Z",
    talkingPoints: "Open on the morning problem\nShow the two-step routine",
    requiredShots: "Close-up of the texture",
    requiredClaims: "Supports the skin barrier",
    prohibitedClaims: "Cures eczema",
    callToAction: "Tap the link to learn more",
    ...overrides,
  });
}

describe("creator-brief form mapping", () => {
  it("maps the complete §7.3 structured context onto the shared contract", () => {
    const brief = parseCreatorBriefForm(completeForm());
    expect(brief).toEqual({
      deliverableKind: "creator_brief",
      angle: "Morning routine reset",
      platform: "Instagram",
      targetDurationSeconds: 45,
      deliverableFormat: "Vertical video",
      deadlineAt: "2026-09-20T09:00:00.000Z",
      talkingPoints: [
        "Open on the morning problem",
        "Show the two-step routine",
      ],
      requiredShots: ["Close-up of the texture"],
      requiredClaims: ["Supports the skin barrier"],
      prohibitedClaims: ["Cures eczema"],
      callToAction: "Tap the link to learn more",
    });
  });

  it("keeps the deadline structured data, normalized to UTC ISO", () => {
    const brief = parseCreatorBriefForm(
      completeForm({ deadlineAt: "2026-09-20T09:30:00.000Z" }),
    );
    expect(brief.deadlineAt).toBe("2026-09-20T09:30:00.000Z");
    expect(
      parseCreatorBriefForm(
        completeForm({ deadlineAt: "2026-09-20T09:30+02:00" }),
      ).deadlineAt,
    ).toBe("2026-09-20T07:30:00.000Z");
    expect(() =>
      parseCreatorBriefForm(completeForm({ deadlineAt: "2026-09-20T09:30" })),
    ).toThrow("deadlineAt must include its time zone");
    expect(() =>
      parseCreatorBriefForm(completeForm({ deadlineAt: "someday soon" })),
    ).toThrow(TextDeliverableFormError);
  });

  it("requires the duration and at least one talking point", () => {
    expect(() =>
      parseCreatorBriefForm(completeForm({ targetDurationSeconds: "" })),
    ).toThrow("targetDurationSeconds is required");
    expect(() =>
      parseCreatorBriefForm(completeForm({ talkingPoints: "  \n " })),
    ).toThrow(ZodError);
  });

  it("delegates bounds to the shared schema", () => {
    expect(() =>
      parseCreatorBriefForm(completeForm({ targetDurationSeconds: "2" })),
    ).toThrow(ZodError);
    expect(() =>
      parseCreatorBriefForm(completeForm({ platform: "x".repeat(101) })),
    ).toThrow(ZodError);
  });
});
