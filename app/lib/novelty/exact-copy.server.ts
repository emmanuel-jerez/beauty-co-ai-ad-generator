import { createHmac } from "node:crypto";

import { exactCopyHashValueSchema } from "~/schemas/novelty";

import { normalizeConceptText } from "./concept-key.server";
import type {
  ExactCopyCohortDescriptor,
  ExactCopyCanonicalizer,
  ExactCopyHasher,
  ExactCopyImplementationRegistry,
  ExactCopyKeyResolver,
  ExactCopyMaterial,
  PreparedExactCopyHashes,
} from "./novelty.types";

type ResolvedExactCopyCohort =
  | {
      readonly status: "unavailable";
      readonly cohort: ExactCopyCohortDescriptor;
    }
  | {
      readonly status: "available";
      readonly cohort: ExactCopyCohortDescriptor;
      readonly canonicalize: ExactCopyCanonicalizer;
      readonly hash: ExactCopyHasher;
      readonly key: Uint8Array;
    };

export const EXACT_COPY_CANONICALIZER_V1 = "v1";
export const EXACT_COPY_HASH_ALGORITHM_V1 = "v1";

export const DEFAULT_EXACT_COPY_IMPLEMENTATIONS: ExactCopyImplementationRegistry =
  {
    canonicalizers: new Map([
      [EXACT_COPY_CANONICALIZER_V1, canonicalizeExactCopyMaterialV1],
    ]),
    hashers: new Map([[EXACT_COPY_HASH_ALGORITHM_V1, hashExactCopyValueV1]]),
  };

export function prepareExactCopyHashes(input: {
  readonly cohorts: readonly ExactCopyCohortDescriptor[];
  readonly material: ExactCopyMaterial;
  readonly registry: ExactCopyImplementationRegistry;
  readonly keys: ExactCopyKeyResolver;
}): PreparedExactCopyHashes {
  if (input.cohorts.length === 0) {
    return {
      status: "unavailable",
      cohortIds: [],
      failure: "exact_copy_registry_empty",
    };
  }

  const resolved = input.cohorts.map<ResolvedExactCopyCohort>((cohort) => {
    const canonicalize = input.registry.canonicalizers.get(
      cohort.canonicalizerVersion,
    );
    const hash = input.registry.hashers.get(cohort.hashAlgorithmVersion);
    const key = input.keys.resolve(cohort.keyVersion);
    if (canonicalize === undefined || hash === undefined || key === undefined) {
      return { status: "unavailable", cohort };
    }
    return { status: "available", cohort, canonicalize, hash, key };
  });
  const unavailable = resolved.filter(
    (entry) => entry.status === "unavailable",
  );
  if (unavailable.length > 0) {
    return {
      status: "unavailable",
      cohortIds: unavailable.map((entry) => entry.cohort.id),
      failure: "exact_copy_cohort_unavailable",
    };
  }

  return {
    status: "available",
    hashes: resolved.flatMap((entry) =>
      entry.status === "available"
        ? [
            {
              cohortId: entry.cohort.id,
              hashValue: entry.hash(
                entry.canonicalize(input.material),
                entry.key,
              ),
            },
          ]
        : [],
    ),
  };
}

export function canonicalizeExactCopyMaterialV1(
  material: ExactCopyMaterial,
): string {
  const files = [...material.files]
    .sort((left, right) => {
      const leftIndex = left.itemIndex ?? -1;
      const rightIndex = right.itemIndex ?? -1;
      return (
        leftIndex - rightIndex ||
        left.kind.localeCompare(right.kind) ||
        left.checksumSha256.localeCompare(right.checksumSha256)
      );
    })
    .map((file) => ({
      checksumSha256: file.checksumSha256,
      itemIndex: file.itemIndex,
      kind: file.kind,
    }));
  return stableCanonicalJson({ content: material.content, files });
}

function stableCanonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") {
    return JSON.stringify(normalizeConceptText(value));
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableCanonicalJson).join(",")}]`;
  }
  if (isUnknownRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableCanonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(null);
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hashExactCopyValueV1(
  canonicalValue: string,
  key: Uint8Array,
): ReturnType<typeof exactCopyHashValueSchema.parse> {
  return exactCopyHashValueSchema.parse(
    createHmac("sha256", key).update(canonicalValue, "utf8").digest("hex"),
  );
}
