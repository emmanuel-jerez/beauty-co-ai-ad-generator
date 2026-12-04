import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  briefFormIssues,
  readFormDateTime,
  readFormJson,
  readFormLines,
  readFormString,
  readOptionalFormInt,
  readOptionalFormString,
  TextDeliverableFormError,
  textDeliverableFormErrorStatus,
} from "./form-values";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe("text-deliverable form values", () => {
  it("reads and trims required strings and refuses blank or missing ones", () => {
    expect(
      readFormString(form({ angle: "  The barrier story " }), "angle"),
    ).toBe("The barrier story");
    expect(() => readFormString(form({}), "angle")).toThrow(
      TextDeliverableFormError,
    );
    expect(() => readFormString(form({ angle: "   " }), "angle")).toThrow(
      "angle is required",
    );
  });

  it("treats an absent or blank optional string as undefined", () => {
    expect(readOptionalFormString(form({}), "offer")).toBeUndefined();
    expect(
      readOptionalFormString(form({ offer: "  " }), "offer"),
    ).toBeUndefined();
    expect(readOptionalFormString(form({ offer: " 20% off " }), "offer")).toBe(
      "20% off",
    );
  });

  it("refuses a file where text was expected", () => {
    const data = new FormData();
    data.set("offer", new File(["x"], "offer.txt"));
    expect(() => readOptionalFormString(data, "offer")).toThrow(
      "offer must be text",
    );
    const lines = new FormData();
    lines.set("restrictions", new File(["x"], "restrictions.txt"));
    expect(() => readFormLines(lines, "restrictions")).toThrow(
      "restrictions must be text",
    );
  });

  it("splits list fields one entry per non-blank line", () => {
    expect(
      readFormLines(
        form({ supportingClaims: " First claim \r\n\n  \nSecond claim" }),
        "supportingClaims",
      ),
    ).toEqual(["First claim", "Second claim"]);
    expect(readFormLines(form({}), "supportingClaims")).toEqual([]);
  });

  it("reads whole numbers and refuses fractions and words", () => {
    expect(
      readOptionalFormInt(form({ targetWordCount: "800" }), "targetWordCount"),
    ).toBe(800);
    expect(readOptionalFormInt(form({}), "targetWordCount")).toBeUndefined();
    expect(() =>
      readOptionalFormInt(form({ targetWordCount: "8.5" }), "targetWordCount"),
    ).toThrow("targetWordCount must be a whole number");
    expect(() =>
      readOptionalFormInt(form({ targetWordCount: "many" }), "targetWordCount"),
    ).toThrow(TextDeliverableFormError);
  });

  it("accepts only zoned date-times and normalizes them to UTC ISO", () => {
    expect(
      readFormDateTime(
        form({ deadlineAt: "2026-09-10T12:30:00.000Z" }),
        "deadlineAt",
      ),
    ).toBe("2026-09-10T12:30:00.000Z");
    expect(
      readFormDateTime(
        form({ deadlineAt: "2026-09-10T17:00-07:00" }),
        "deadlineAt",
      ),
    ).toBe("2026-09-11T00:00:00.000Z");
    // The raw datetime-local payload has no zone; the server must not guess.
    expect(() =>
      readFormDateTime(form({ deadlineAt: "2026-09-10T17:00" }), "deadlineAt"),
    ).toThrow("deadlineAt must include its time zone");
    expect(() =>
      readFormDateTime(
        form({ deadlineAt: "2026-09-10T17:00:30" }),
        "deadlineAt",
      ),
    ).toThrow("deadlineAt must include its time zone");
    expect(() =>
      readFormDateTime(form({ deadlineAt: "2026-13-45T00:00Z" }), "deadlineAt"),
    ).toThrow("deadlineAt must be a valid date and time");
    expect(() =>
      readFormDateTime(form({ deadlineAt: "not a date" }), "deadlineAt"),
    ).toThrow("deadlineAt must be a valid date and time");
  });

  it("parses JSON fields and refuses malformed ones", () => {
    expect(readFormJson(form({ sources: "[]" }), "sources")).toEqual([]);
    expect(() => readFormJson(form({ sources: "{" }), "sources")).toThrow(
      "sources must be valid JSON",
    );
    expect(() => readFormJson(form({}), "sources")).toThrow(
      "sources is required",
    );
  });

  it("classifies only caller mistakes as 400", () => {
    expect(
      textDeliverableFormErrorStatus(new TextDeliverableFormError("x")),
    ).toBe(400);
    const zodFailure = z.string().safeParse(42);
    expect(zodFailure.success).toBe(false);
    if (!zodFailure.success) {
      expect(textDeliverableFormErrorStatus(zodFailure.error)).toBe(400);
    }
    expect(textDeliverableFormErrorStatus(new Error("database down"))).toBe(
      null,
    );
  });

  it("summarizes schema failures as bounded field messages without values", () => {
    const parsed = z
      .object({
        angle: z.string().min(1),
        talkingPoints: z.array(z.string()).min(1),
      })
      .safeParse({ angle: 42, talkingPoints: [] });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const issues = briefFormIssues(parsed.error);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.length).toBeLessThanOrEqual(8);
    expect(issues[0]).toMatch(/^angle: /u);
    expect(issues.join("\n")).not.toContain("42");

    const rootFailure = z.string().safeParse(42);
    expect(rootFailure.success).toBe(false);
    if (!rootFailure.success) {
      const rootIssues = briefFormIssues(rootFailure.error);
      expect(rootIssues[0]).not.toMatch(/^: /u);
    }
  });
});
