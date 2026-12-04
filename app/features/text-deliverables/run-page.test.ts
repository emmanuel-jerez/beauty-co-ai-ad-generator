import { describe, expect, it } from "vitest";

import { acceptedOutputOf, ACTIVE_RUN_STATUSES } from "./run-page";

describe("run page helpers", () => {
  it("names exactly the statuses the launch state machine treats as active", () => {
    expect(ACTIVE_RUN_STATUSES).toEqual([
      "queued",
      "running",
      "cancel-requested",
    ]);
  });

  it("returns the accepted attempt's published output", () => {
    const result = acceptedOutputOf({
      attempts: [
        { id: "a1", status: "rejected" },
        { id: "a2", status: "accepted" },
      ],
      outputs: [{ generationAttemptId: "a2" }],
    });
    expect(result?.attempt.id).toBe("a2");
    expect(result?.output.generationAttemptId).toBe("a2");
  });

  it("returns nothing while no attempt is accepted or its output is withheld", () => {
    expect(
      acceptedOutputOf({
        attempts: [{ id: "a1", status: "rejected" }],
        outputs: [],
      }),
    ).toBeUndefined();
    // The read model withholds expired or unpublished outputs; an accepted
    // attempt without a visible output must not invent one.
    expect(
      acceptedOutputOf({
        attempts: [{ id: "a1", status: "accepted" }],
        outputs: [],
      }),
    ).toBeUndefined();
  });
});
