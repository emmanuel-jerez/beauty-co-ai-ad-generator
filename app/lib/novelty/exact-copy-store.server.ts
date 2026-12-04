import { and, asc, eq, exists, gt, ne, or, sql } from "drizzle-orm";

import type { DatabaseTransaction } from "~/lib/db/client.server";
import {
  exactCopyCohorts,
  generationExactCopyHashes,
  generationOutputFiles,
} from "~/lib/db/schema";
import {
  generationOutputContentSchema,
  type GenerationOutputId,
} from "~/schemas/generation";
import type { GenerationPolicyId } from "~/schemas/generation-config";
import {
  EXACT_COPY_EVIDENCE_COMPARISON_LIMIT,
  type NoveltyEvidence,
} from "~/schemas/novelty";

import { NoveltyStateError } from "./novelty-errors.server";
import type {
  ExactCopyCohortDescriptor,
  ExactCopyImplementationRegistry,
  ExactCopyKeyResolver,
  ExactCopyMaterial,
  NoveltyComparisonFailure,
  PreparedExactCopyHash,
} from "./novelty.types";
import { prepareExactCopyHashes } from "./exact-copy.server";

const MILLISECONDS_PER_DAY = 86_400_000;

export interface ExactCopyEvaluation {
  readonly comparisons: NoveltyEvidence["exactCopyComparisons"];
  readonly hashes: readonly PreparedExactCopyHash[];
  readonly failures: readonly NoveltyComparisonFailure[];
  readonly notes: readonly string[];
}

/**
 * Computes every still-required cohort before returning any hash. The table
 * lock keeps cohort rotation from changing that fanout set mid-evaluation.
 */
export async function evaluateExactCopy(
  tx: DatabaseTransaction,
  input: {
    readonly outputId: GenerationOutputId;
    readonly content: ReturnType<typeof generationOutputContentSchema.parse>;
    readonly evaluatedAt: Date;
    readonly keys: ExactCopyKeyResolver;
    readonly implementations: ExactCopyImplementationRegistry;
  },
): Promise<ExactCopyEvaluation> {
  await tx.execute(sql`LOCK TABLE ${exactCopyCohorts} IN SHARE MODE`);
  const cohortRows = await tx
    .select({
      id: exactCopyCohorts.id,
      canonicalizerVersion: exactCopyCohorts.canonicalizerVersion,
      hashAlgorithmVersion: exactCopyCohorts.hashAlgorithmVersion,
      keyVersion: exactCopyCohorts.keyVersion,
      status: exactCopyCohorts.status,
    })
    .from(exactCopyCohorts)
    .where(
      or(
        eq(exactCopyCohorts.status, "current"),
        exists(
          tx
            .select({ id: generationExactCopyHashes.id })
            .from(generationExactCopyHashes)
            .where(
              and(
                eq(
                  generationExactCopyHashes.exactCopyCohortId,
                  exactCopyCohorts.id,
                ),
                gt(generationExactCopyHashes.protectedUntil, input.evaluatedAt),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(exactCopyCohorts.createdAt), asc(exactCopyCohorts.id));

  const currentCount = cohortRows.filter(
    (cohort) => cohort.status === "current",
  ).length;
  const retiredProtected = cohortRows.filter(
    (cohort) => cohort.status === "retired",
  );
  if (currentCount !== 1 || retiredProtected.length > 0) {
    return {
      comparisons: [],
      hashes: [],
      failures: [
        currentCount === 0
          ? "exact_copy_registry_empty"
          : "exact_copy_cohort_unavailable",
      ],
      notes: retiredProtected.map(
        (cohort) => `unavailable_exact_copy_cohort:${cohort.id}`,
      ),
    };
  }

  if (cohortRows.length > EXACT_COPY_EVIDENCE_COMPARISON_LIMIT) {
    return {
      comparisons: [],
      hashes: [],
      failures: ["exact_copy_evidence_capacity_exceeded"],
      notes: [
        `exact_copy_required_cohort_count:${cohortRows.length}`,
        `exact_copy_evidence_capacity:${EXACT_COPY_EVIDENCE_COMPARISON_LIMIT}`,
      ],
    };
  }

  const material: ExactCopyMaterial = {
    content: input.content,
    files: await loadExactCopyFiles(tx, input.outputId),
  };
  const cohorts: ExactCopyCohortDescriptor[] = cohortRows.map((cohort) => ({
    id: cohort.id,
    canonicalizerVersion: cohort.canonicalizerVersion,
    hashAlgorithmVersion: cohort.hashAlgorithmVersion,
    keyVersion: cohort.keyVersion,
  }));
  const prepared = prepareExactCopyHashes({
    cohorts,
    material,
    registry: input.implementations,
    keys: input.keys,
  });
  if (prepared.status === "unavailable") {
    return {
      comparisons: [],
      hashes: [],
      failures: [prepared.failure],
      notes: prepared.cohortIds.map(
        (cohortId) => `unavailable_exact_copy_cohort:${cohortId}`,
      ),
    };
  }

  await lockExactCopyHashes(tx, prepared.hashes);

  const comparisons: NoveltyEvidence["exactCopyComparisons"] = [];
  for (const hash of prepared.hashes) {
    const matches = await tx
      .select({ id: generationExactCopyHashes.id })
      .from(generationExactCopyHashes)
      .where(
        and(
          eq(generationExactCopyHashes.exactCopyCohortId, hash.cohortId),
          eq(generationExactCopyHashes.hashValue, hash.hashValue),
          gt(generationExactCopyHashes.protectedUntil, input.evaluatedAt),
          ne(generationExactCopyHashes.generationOutputId, input.outputId),
        ),
      )
      .limit(1);
    comparisons.push({ cohortId: hash.cohortId, matched: matches.length > 0 });
  }
  return { comparisons, hashes: prepared.hashes, failures: [], notes: [] };
}

/** Serializes equal cohort/hash checks across otherwise unrelated workflows. */
async function lockExactCopyHashes(
  tx: DatabaseTransaction,
  hashes: readonly PreparedExactCopyHash[],
): Promise<void> {
  const identities = hashes
    .map((hash) => `${hash.cohortId}:${hash.hashValue}`)
    .sort();
  for (const identity of identities) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${identity}::text, 0))`,
    );
  }
}

async function loadExactCopyFiles(
  tx: DatabaseTransaction,
  outputId: GenerationOutputId,
): Promise<ExactCopyMaterial["files"]> {
  return tx
    .select({
      kind: generationOutputFiles.kind,
      itemIndex: generationOutputFiles.itemIndex,
      checksumSha256: generationOutputFiles.checksumSha256,
    })
    .from(generationOutputFiles)
    .where(eq(generationOutputFiles.generationOutputId, outputId))
    .orderBy(
      asc(generationOutputFiles.itemIndex),
      asc(generationOutputFiles.id),
    );
}

export async function persistExactCopyHashes(
  tx: DatabaseTransaction,
  input: {
    readonly outputId: GenerationOutputId;
    readonly policyId: GenerationPolicyId;
    readonly hashes: readonly PreparedExactCopyHash[];
    readonly protectedUntil: Date;
  },
): Promise<void> {
  for (const hash of input.hashes) {
    const inserted = await tx
      .insert(generationExactCopyHashes)
      .values({
        exactCopyCohortId: hash.cohortId,
        generationOutputId: input.outputId,
        hashValue: hash.hashValue,
        generationPolicyId: input.policyId,
        protectedUntil: input.protectedUntil,
      })
      .onConflictDoNothing({
        target: [
          generationExactCopyHashes.exactCopyCohortId,
          generationExactCopyHashes.generationOutputId,
        ],
      })
      .returning({ id: generationExactCopyHashes.id });
    if (inserted.length > 0) continue;
    const rows = await tx
      .select({
        hashValue: generationExactCopyHashes.hashValue,
        policyId: generationExactCopyHashes.generationPolicyId,
      })
      .from(generationExactCopyHashes)
      .where(
        and(
          eq(generationExactCopyHashes.exactCopyCohortId, hash.cohortId),
          eq(generationExactCopyHashes.generationOutputId, input.outputId),
        ),
      )
      .limit(1);
    const existing = rows[0];
    if (
      existing === undefined ||
      existing.hashValue !== hash.hashValue ||
      existing.policyId !== input.policyId
    ) {
      throw new NoveltyStateError(
        "replay_conflict",
        "The exact-copy replay conflicts with the persisted hash provenance.",
      );
    }
  }
}

export function retentionDeadline(value: Date, days: number): Date {
  return new Date(value.getTime() + days * MILLISECONDS_PER_DAY);
}
