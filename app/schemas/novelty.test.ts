import { describe, expect, it } from "vitest";

import {
  canTransitionExactCopyCohortStatus,
  canTransitionNoveltyReservationStatus,
  EXACT_COPY_COHORT_STATUSES,
  exactCopyHashValueSchema,
  FINGERPRINT_SUBJECTS,
  NOVELTY_CONCEPT_KEY_MAX_LENGTH,
  NOVELTY_DECISION_STAGES,
  NOVELTY_OUTCOMES,
  NOVELTY_RESERVATION_STATUSES,
  noveltyConceptKeySchema,
  noveltyEvidenceSchema,
  TERMINAL_EXACT_COPY_COHORT_STATUSES,
} from "./novelty";

describe("novelty outcome vocabulary", () => {
  it("is the five terminal outcomes product brief §15.6 names, verbatim", () => {
    expect([...NOVELTY_OUTCOMES]).toEqual([
      "novel",
      "similar_with_disclosure",
      "authorized_reuse",
      "no_acceptable_candidate",
      "failed_unknown",
    ]);
  });

  it("gives failure its own outcome, so failure can never read as novel", () => {
    expect(NOVELTY_OUTCOMES).toContain("failed_unknown");
    expect(NOVELTY_OUTCOMES.indexOf("failed_unknown")).not.toBe(
      NOVELTY_OUTCOMES.indexOf("novel"),
    );
  });
});

describe("fingerprint subjects and decision stages", () => {
  it("measures the direction before spend and the output after it", () => {
    expect([...FINGERPRINT_SUBJECTS]).toEqual([
      "candidate_direction",
      "output",
    ]);
    expect([...NOVELTY_DECISION_STAGES]).toEqual([
      "candidate_direction",
      "output",
    ]);
  });
});

describe("reservation lifecycle", () => {
  it("is the two states an atomic claim can hold", () => {
    expect([...NOVELTY_RESERVATION_STATUSES]).toEqual(["reserved", "released"]);
  });

  it("lets the same logical holder release and reclaim across replays", () => {
    expect(canTransitionNoveltyReservationStatus("reserved", "released")).toBe(
      true,
    );
    expect(canTransitionNoveltyReservationStatus("released", "reserved")).toBe(
      true,
    );
    expect(canTransitionNoveltyReservationStatus("reserved", "reserved")).toBe(
      false,
    );
  });
});

describe("exact-copy cohort lifecycle", () => {
  it("is the three states a comparison cohort moves through", () => {
    expect([...EXACT_COPY_COHORT_STATUSES]).toEqual([
      "current",
      "superseded",
      "retired",
    ]);
  });

  it("marks exactly the one state no evaluation may need again", () => {
    expect([...TERMINAL_EXACT_COPY_COHORT_STATUSES]).toEqual(["retired"]);
  });

  it("rotates forward only: current is superseded, then retired", () => {
    expect(canTransitionExactCopyCohortStatus("current", "superseded")).toBe(
      true,
    );
    expect(canTransitionExactCopyCohortStatus("superseded", "retired")).toBe(
      true,
    );
    // The current cohort always has (or is about to have) dependent hashes,
    // so it can never retire in place.
    expect(canTransitionExactCopyCohortStatus("current", "retired")).toBe(
      false,
    );
    expect(canTransitionExactCopyCohortStatus("superseded", "current")).toBe(
      false,
    );
    expect(canTransitionExactCopyCohortStatus("retired", "superseded")).toBe(
      false,
    );
  });
});

describe("exact-copy hash values", () => {
  it("accepts keyed one-way digests across today's algorithms", () => {
    const hmacSha256 = "a".repeat(64);
    const sha512 = "0123456789abcdef".repeat(8);

    expect(exactCopyHashValueSchema.parse(hmacSha256)).toBe(hmacSha256);
    expect(exactCopyHashValueSchema.parse(sha512)).toBe(sha512);
  });

  it("rejects anything that could be content rather than a digest", () => {
    expect(exactCopyHashValueSchema.safeParse("A".repeat(64)).success).toBe(
      false,
    );
    expect(exactCopyHashValueSchema.safeParse("f".repeat(31)).success).toBe(
      false,
    );
    expect(exactCopyHashValueSchema.safeParse("f".repeat(129)).success).toBe(
      false,
    );
    expect(
      exactCopyHashValueSchema.safeParse("the canonical text itself").success,
    ).toBe(false);
  });
});

describe("concept keys", () => {
  it("accepts a bounded deterministic key", () => {
    expect(noveltyConceptKeySchema.parse("concept:v1:abc123")).toBe(
      "concept:v1:abc123",
    );
  });

  it("rejects blank and unbounded keys, like the outbox key it mirrors", () => {
    expect(noveltyConceptKeySchema.safeParse("  ").success).toBe(false);
    expect(
      noveltyConceptKeySchema.safeParse(
        "x".repeat(NOVELTY_CONCEPT_KEY_MAX_LENGTH + 1),
      ).success,
    ).toBe(false);
  });
});

describe("novelty evidence", () => {
  const fingerprintId = "0d6f9c1a-8b2e-4f3a-9c5d-1e2f3a4b5c6d";
  const cohortId = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";

  it("preserves identifiers and measurements only", () => {
    const evidence = {
      nearestMatches: [{ fingerprintId, distance: 0.12 }],
      exactCopyComparisons: [{ cohortId, matched: false }],
      notes: ["nearest match below threshold"],
    };

    expect(noveltyEvidenceSchema.parse(evidence)).toEqual(evidence);
  });

  it("rejects a distance outside the cosine ceiling", () => {
    expect(
      noveltyEvidenceSchema.safeParse({
        nearestMatches: [{ fingerprintId, distance: 2.5 }],
        exactCopyComparisons: [],
        notes: [],
      }).success,
    ).toBe(false);
  });

  it("rejects evidence smuggling extra material beside the identifiers", () => {
    expect(
      noveltyEvidenceSchema.safeParse({
        nearestMatches: [
          { fingerprintId, distance: 0.1, canonicalText: "the content" },
        ],
        exactCopyComparisons: [],
        notes: [],
      }).success,
    ).toBe(false);
  });
});
