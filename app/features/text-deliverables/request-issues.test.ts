import { describe, expect, it } from "vitest";

import {
  composeFieldLabels,
  describeRequestIssue,
  fieldLabelsFrom,
  parseRequestIssue,
  requestIssueStep,
} from "./request-issues";
import {
  GENERATION_REQUEST_STEPS,
  generationRequestStep,
  generationRequestStepId,
} from "./request-steps";

describe("request issues", () => {
  it("reads a shared-schema issue back into its field path", () => {
    expect(parseRequestIssue("targetWordCount: Too small")).toEqual({
      raw: "targetWordCount: Too small",
      path: ["targetWordCount"],
      message: "Too small",
    });
    expect(
      parseRequestIssue(
        "placements.0.pixelHeight: must supply pixel dimensions as a pair or not at all",
      ),
    ).toEqual({
      raw: "placements.0.pixelHeight: must supply pixel dimensions as a pair or not at all",
      path: ["placements", "0", "pixelHeight"],
      message: "must supply pixel dimensions as a pair or not at all",
    });
  });

  it("keeps a message that itself contains a colon whole", () => {
    expect(
      parseRequestIssue(
        "targetWordCount: Invalid input: expected number, received NaN",
      ),
    ).toEqual({
      raw: "targetWordCount: Invalid input: expected number, received NaN",
      path: ["targetWordCount"],
      message: "Invalid input: expected number, received NaN",
    });
  });

  it("reads the form reader's sentences as their field", () => {
    expect(parseRequestIssue("quantity is required")).toEqual({
      raw: "quantity is required",
      path: ["quantity"],
      message: "is required",
    });
    expect(parseRequestIssue("deadlineAt must include its time zone")).toEqual({
      raw: "deadlineAt must include its time zone",
      path: ["deadlineAt"],
      message: "must include its time zone",
    });
  });

  it("treats anything else as a general message with no field", () => {
    for (const raw of [
      "Invalid input: expected object, received string",
      "The request was not committed.",
      "Something: odd: happened",
    ]) {
      expect(parseRequestIssue(raw)).toEqual({ raw, path: [], message: raw });
    }
  });

  it("assigns each issue to the step that owns its field", () => {
    expect(requestIssueStep(parseRequestIssue("productId is required"))).toBe(
      "context",
    );
    expect(requestIssueStep(parseRequestIssue("funnelId: Invalid UUID"))).toBe(
      "context",
    );
    expect(
      requestIssueStep(parseRequestIssue("sources must be valid JSON")),
    ).toBe("sources");
    expect(
      requestIssueStep(parseRequestIssue("sources.0.text: must be non-empty")),
    ).toBe("sources");
    expect(requestIssueStep(parseRequestIssue("angle: Too big"))).toBe("brief");
    expect(requestIssueStep(parseRequestIssue("Nothing to see"))).toBe(
      "review",
    );
  });

  it("describes an issue by its visible label and falls back to the raw path", () => {
    const labels = composeFieldLabels(
      fieldLabelsFrom({ productId: "Product" }),
      fieldLabelsFrom({ angle: "Angle", constructor: "Never" }),
    );
    expect(
      describeRequestIssue(parseRequestIssue("productId is required"), labels),
    ).toBe("Product: is required");
    expect(
      describeRequestIssue(parseRequestIssue("angle: Too big"), labels),
    ).toBe("Angle: Too big");
    expect(
      describeRequestIssue(parseRequestIssue("mystery.0: Too big"), labels),
    ).toBe("mystery.0: Too big");
    expect(
      describeRequestIssue(parseRequestIssue("A general message"), labels),
    ).toBe("A general message");
    // Only own labels count: a prototype key is not a field.
    expect(labels(["toString"])).toBeUndefined();
  });
});

describe("request steps", () => {
  it("runs from campaign context to review with sources optional", () => {
    expect(GENERATION_REQUEST_STEPS.map((step) => step.key)).toEqual([
      "context",
      "brief",
      "sources",
      "review",
    ]);
    expect(GENERATION_REQUEST_STEPS.map((step) => step.number)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(
      GENERATION_REQUEST_STEPS.filter((step) => step.optional).map(
        (step) => step.key,
      ),
    ).toEqual(["sources"]);
    expect(generationRequestStep("review").title).toBe("Review and generate");
  });

  it("scopes step ids to the request form they belong to", () => {
    expect(generationRequestStepId("advertorial-request", "brief")).toBe(
      "advertorial-request-step-brief",
    );
  });
});
