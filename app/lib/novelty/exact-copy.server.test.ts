import { describe, expect, it } from "vitest";

import { exactCopyCohortIdSchema } from "~/schemas/novelty";

import {
  DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
  canonicalizeExactCopyMaterialV1,
  prepareExactCopyHashes,
} from "./exact-copy.server";
import type {
  ExactCopyCohortDescriptor,
  ExactCopyMaterial,
} from "./novelty.types";

const material: ExactCopyMaterial = {
  content: {
    deliverableKind: "advertorial",
    headline: "  Barrier   Support ",
    sections: [{ body: "A real story." }],
  },
  files: [],
};

const cohortA: ExactCopyCohortDescriptor = {
  id: exactCopyCohortIdSchema.parse("00000000-0000-4000-8000-000000000001"),
  canonicalizerVersion: "v1",
  hashAlgorithmVersion: "v1",
  keyVersion: "key-a",
};
const cohortB: ExactCopyCohortDescriptor = {
  ...cohortA,
  id: exactCopyCohortIdSchema.parse("00000000-0000-4000-8000-000000000002"),
  keyVersion: "key-b",
};

describe("exact-copy cohorts", () => {
  it("canonicalizes formatting and file ordering deterministically", () => {
    const reordered: ExactCopyMaterial = {
      content: {
        sections: [{ body: "a REAL story." }],
        headline: "barrier support",
        deliverableKind: "advertorial",
      },
      files: [],
    };
    expect(canonicalizeExactCopyMaterialV1(material)).toBe(
      canonicalizeExactCopyMaterialV1(reordered),
    );
  });

  it("fans out under every cohort without returning partial coverage", () => {
    const keys = new Map([
      ["key-a", new Uint8Array([1, 2, 3])],
      ["key-b", new Uint8Array([4, 5, 6])],
    ]);
    const result = prepareExactCopyHashes({
      cohorts: [cohortA, cohortB],
      material,
      registry: DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
      keys: { resolve: (version) => keys.get(version) },
    });

    expect(result.status).toBe("available");
    if (result.status !== "available") return;
    expect(result.hashes).toHaveLength(2);
    expect(result.hashes[0]?.hashValue).not.toBe(result.hashes[1]?.hashValue);
    expect(JSON.stringify(result)).not.toContain("Barrier Support");
  });

  it.each([
    { label: "a key", cohort: cohortA, resolve: () => undefined },
    {
      label: "an implementation",
      cohort: { ...cohortA, canonicalizerVersion: "missing" },
      resolve: () => new Uint8Array([1]),
    },
  ])(
    "fails the complete fan-out when $label is unavailable",
    ({ cohort, resolve }) => {
      const result = prepareExactCopyHashes({
        cohorts: [cohort, cohortB],
        material,
        registry: DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
        keys: { resolve },
      });
      expect(result).toMatchObject({
        status: "unavailable",
        failure: "exact_copy_cohort_unavailable",
      });
      expect("hashes" in result).toBe(false);
    },
  );

  it("fails closed when no cohort can establish coverage", () => {
    expect(
      prepareExactCopyHashes({
        cohorts: [],
        material,
        registry: DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
        keys: { resolve: () => new Uint8Array([1]) },
      }),
    ).toEqual({
      status: "unavailable",
      cohortIds: [],
      failure: "exact_copy_registry_empty",
    });
  });
});
