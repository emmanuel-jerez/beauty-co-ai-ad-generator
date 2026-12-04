import { describe, expect, it } from "vitest";

import type { GenerationCandidateDirection } from "~/schemas/generation";

import { createNoveltyConceptKey } from "./concept-key.server";

describe("novelty concept identity", () => {
  it("is stable across non-conceptual formatting and element order", () => {
    const first = createNoveltyConceptKey({
      summary: "  Barrier   repair  ",
      angle: "SCIENCE first",
      hook: "Why is skin dry?",
      keyElements: ["Ceramides", "Before and after"],
    });
    const second = createNoveltyConceptKey({
      summary: "barrier repair",
      angle: "science FIRST",
      hook: "Why is skin dry?",
      keyElements: ["before and after", "ceramides"],
    });

    expect(first).toBe(second);
    expect(first).toMatch(/^concept:v1:[0-9a-f]{64}$/u);
  });

  it("changes when the creative direction changes", () => {
    const base: Omit<GenerationCandidateDirection, "hook"> = {
      summary: "barrier repair",
      angle: "science first",
      keyElements: [],
    };
    expect(
      createNoveltyConceptKey({ ...base, hook: "Why is skin dry?" }),
    ).not.toBe(
      createNoveltyConceptKey({ ...base, hook: "What fixes dry skin?" }),
    );
  });
});
