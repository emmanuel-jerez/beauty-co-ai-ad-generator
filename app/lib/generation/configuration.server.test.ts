import { describe, expect, it } from "vitest";

import { EXACT_COPY_EVIDENCE_COMPARISON_LIMIT } from "~/schemas/novelty";

import { exactCopyCohortRotationViolation } from "./configuration.server";

const availableKeys = {
  resolve: (version: string): Uint8Array | undefined =>
    new Set(["old-key", "new-key"]).has(version)
      ? new Uint8Array(32)
      : undefined,
};

const proposed = {
  canonicalizerVersion: "v1",
  hashAlgorithmVersion: "v1",
  keyVersion: "new-key",
};

describe("exact-copy cohort rotation validation", () => {
  it("accepts a fully executable prospective protected-cohort set", () => {
    expect(
      exactCopyCohortRotationViolation({
        protectedCohorts: [
          {
            canonicalizerVersion: "v1",
            hashAlgorithmVersion: "v1",
            keyVersion: "old-key",
            status: "superseded",
          },
        ],
        proposed,
        keys: availableKeys,
      }),
    ).toBeNull();
  });

  it.each([
    {
      canonicalizerVersion: "removed",
      hashAlgorithmVersion: "v1",
      keyVersion: "old-key",
      status: "superseded",
    },
    {
      canonicalizerVersion: "v1",
      hashAlgorithmVersion: "v1",
      keyVersion: "missing-key",
      status: "superseded",
    },
    {
      canonicalizerVersion: "v1",
      hashAlgorithmVersion: "v1",
      keyVersion: "old-key",
      status: "retired",
    },
  ])("rejects an unavailable protected cohort %#", (protectedCohort) => {
    expect(
      exactCopyCohortRotationViolation({
        protectedCohorts: [protectedCohort],
        proposed,
        keys: availableKeys,
      }),
    ).toBe("cohort_unavailable");
  });

  it("rejects a rotation that leaves no evidence slot for its new cohort", () => {
    expect(
      exactCopyCohortRotationViolation({
        protectedCohorts: Array.from(
          { length: EXACT_COPY_EVIDENCE_COMPARISON_LIMIT },
          () => ({
            canonicalizerVersion: "v1",
            hashAlgorithmVersion: "v1",
            keyVersion: "old-key",
            status: "superseded",
          }),
        ),
        proposed,
        keys: availableKeys,
      }),
    ).toBe("evidence_capacity_exceeded");
  });
});
