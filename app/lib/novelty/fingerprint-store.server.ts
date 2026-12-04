import { and, asc, eq, gt, ne, sql, type SQL } from "drizzle-orm";

import type { DatabaseTransaction } from "~/lib/db/client.server";
import type { GenerationFingerprint } from "~/lib/db/db.types";
import {
  generationAttempts,
  generationFingerprints,
  promptVersions,
} from "~/lib/db/schema";
import type {
  GenerationAttemptId,
  GenerationCandidateDirection,
  GenerationWorkflowId,
} from "~/schemas/generation";
import type {
  EmbeddingDistanceFunction,
  GenerationPolicyConfig,
  GenerationPolicyId,
  PromptVersionId,
} from "~/schemas/generation-config";
import type {
  FingerprintSubject,
  GenerationFingerprintId,
  NoveltyEvidence,
} from "~/schemas/novelty";

import { normalizeConceptText } from "./concept-key.server";
import { NoveltyStateError } from "./novelty-errors.server";
import {
  evaluateJudgeConfiguration,
  fingerprintMeasurementFailure,
  persistedFingerprintMatches,
} from "./novelty-signals";
import type {
  FingerprintMeasurement,
  NoveltyComparisonFailure,
  NoveltyJudgeResult,
} from "./novelty.types";

const MILLISECONDS_PER_DAY = 86_400_000;
const MAX_NEAREST_MATCHES = 50;
const MAX_STRUCTURED_COMPARISONS = 50;
const SUPPORTED_COMPARISON_FEATURES = new Set(["angle", "hook"]);

export interface FingerprintEvaluation {
  readonly fingerprintId: GenerationFingerprintId | null;
  readonly nearestMatches: NoveltyEvidence["nearestMatches"];
  readonly failures: readonly NoveltyComparisonFailure[];
}

/** Persists a compatible fingerprint and performs an exact, bounded search. */
export async function evaluateFingerprint(
  tx: DatabaseTransaction,
  input: {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly generationPolicyId: GenerationPolicyId;
    readonly subject: FingerprintSubject;
    readonly fingerprint: FingerprintMeasurement;
    readonly policy: GenerationPolicyConfig;
    readonly evaluatedAt: Date;
  },
): Promise<FingerprintEvaluation> {
  const measurementFailure = fingerprintMeasurementFailure(
    input.policy,
    input.fingerprint,
  );
  if (measurementFailure !== undefined) {
    return {
      fingerprintId: null,
      nearestMatches: [],
      failures: [measurementFailure],
    };
  }
  const expectedSpace = input.policy.novelty.embeddingSpace;

  const inserted = await tx
    .insert(generationFingerprints)
    .values({
      generationWorkflowId: input.generationWorkflowId,
      generationAttemptId: input.generationAttemptId,
      subject: input.subject,
      embedding: input.fingerprint.embedding,
      embeddingModel: expectedSpace.model,
      embeddingDimensions: expectedSpace.dimensions,
      distanceFunction: expectedSpace.distanceFunction,
      fingerprintSchemaVersion: expectedSpace.fingerprintSchemaVersion,
      generationPolicyId: input.generationPolicyId,
      expiresAt: addDays(
        input.evaluatedAt,
        input.policy.retention.fingerprintRetentionDays,
      ),
    })
    .onConflictDoNothing({
      target: [
        generationFingerprints.generationAttemptId,
        generationFingerprints.subject,
        generationFingerprints.embeddingModel,
        generationFingerprints.embeddingDimensions,
        generationFingerprints.distanceFunction,
        generationFingerprints.fingerprintSchemaVersion,
      ],
    })
    .returning();

  const fingerprint =
    inserted[0] ??
    (await findFingerprint(tx, {
      attemptId: input.generationAttemptId,
      subject: input.subject,
      measurement: input.fingerprint,
    }));
  if (
    fingerprint === undefined ||
    fingerprint.generationWorkflowId !== input.generationWorkflowId ||
    fingerprint.generationPolicyId !== input.generationPolicyId ||
    !persistedFingerprintMatches(fingerprint, input.fingerprint)
  ) {
    throw new NoveltyStateError(
      "fingerprint_conflict",
      "The persisted fingerprint conflicts with this novelty evaluation.",
    );
  }

  const nearestMatches = await findNearestMatches(tx, {
    workflowId: input.generationWorkflowId,
    attemptId: input.generationAttemptId,
    subject: input.subject,
    measurement: input.fingerprint,
    evaluatedAt: input.evaluatedAt,
  });
  return { fingerprintId: fingerprint.id, nearestMatches, failures: [] };
}

async function findFingerprint(
  tx: DatabaseTransaction,
  input: {
    readonly attemptId: GenerationAttemptId;
    readonly subject: FingerprintSubject;
    readonly measurement: FingerprintMeasurement;
  },
): Promise<GenerationFingerprint | undefined> {
  const space = input.measurement.space;
  const rows = await tx
    .select()
    .from(generationFingerprints)
    .where(
      and(
        eq(generationFingerprints.generationAttemptId, input.attemptId),
        eq(generationFingerprints.subject, input.subject),
        eq(generationFingerprints.embeddingModel, space.model),
        eq(generationFingerprints.embeddingDimensions, space.dimensions),
        eq(generationFingerprints.distanceFunction, space.distanceFunction),
        eq(
          generationFingerprints.fingerprintSchemaVersion,
          space.fingerprintSchemaVersion,
        ),
      ),
    )
    .limit(1);
  return rows[0];
}

async function findNearestMatches(
  tx: DatabaseTransaction,
  input: {
    readonly workflowId: GenerationWorkflowId;
    readonly attemptId: GenerationAttemptId;
    readonly subject: FingerprintSubject;
    readonly measurement: FingerprintMeasurement;
    readonly evaluatedAt: Date;
  },
): Promise<NoveltyEvidence["nearestMatches"]> {
  const vector = `[${input.measurement.embedding.join(",")}]`;
  const distance = distanceExpression(
    input.measurement.space.distanceFunction,
    vector,
  );
  const rows = await tx
    .select({ id: generationFingerprints.id, distance })
    .from(generationFingerprints)
    .where(
      and(
        eq(generationFingerprints.generationWorkflowId, input.workflowId),
        ne(generationFingerprints.generationAttemptId, input.attemptId),
        eq(generationFingerprints.subject, input.subject),
        eq(
          generationFingerprints.embeddingModel,
          input.measurement.space.model,
        ),
        eq(
          generationFingerprints.embeddingDimensions,
          input.measurement.space.dimensions,
        ),
        eq(
          generationFingerprints.distanceFunction,
          input.measurement.space.distanceFunction,
        ),
        eq(
          generationFingerprints.fingerprintSchemaVersion,
          input.measurement.space.fingerprintSchemaVersion,
        ),
        gt(generationFingerprints.expiresAt, input.evaluatedAt),
      ),
    )
    .orderBy(distance, generationFingerprints.id)
    .limit(MAX_NEAREST_MATCHES);

  return rows.flatMap((row) => {
    const measured = Number(row.distance);
    if (!Number.isFinite(measured) || measured > 2) return [];
    return [{ fingerprintId: row.id, distance: Math.max(0, measured) }];
  });
}

function distanceExpression(
  distanceFunction: EmbeddingDistanceFunction,
  vector: string,
): SQL<number> {
  if (distanceFunction === "cosine") {
    return sql<number>`${generationFingerprints.embedding} <=> ${vector}::vector`.mapWith(
      Number,
    );
  }
  if (distanceFunction === "l2") {
    return sql<number>`${generationFingerprints.embedding} <-> ${vector}::vector`.mapWith(
      Number,
    );
  }
  return sql<number>`1 + (${generationFingerprints.embedding} <#> ${vector}::vector)`.mapWith(
    Number,
  );
}

export async function compareStructuredFeatures(
  tx: DatabaseTransaction,
  workflowId: GenerationWorkflowId,
  attemptId: GenerationAttemptId,
  current: GenerationCandidateDirection,
  configuredFeatures: readonly string[],
): Promise<{
  readonly matches: readonly string[];
  readonly failures: readonly NoveltyComparisonFailure[];
}> {
  if (
    configuredFeatures.some(
      (feature) => !SUPPORTED_COMPARISON_FEATURES.has(feature),
    )
  ) {
    return {
      matches: [],
      failures: ["structured_comparison_unavailable"],
    };
  }
  if (configuredFeatures.length === 0) return { matches: [], failures: [] };

  const rows = await tx
    .select({ direction: generationAttempts.candidateDirection })
    .from(generationAttempts)
    .where(
      and(
        eq(generationAttempts.generationWorkflowId, workflowId),
        ne(generationAttempts.id, attemptId),
      ),
    )
    .orderBy(asc(generationAttempts.attemptNumber))
    .limit(MAX_STRUCTURED_COMPARISONS);
  const matches = configuredFeatures.filter((feature) => {
    const currentValue = directionFeature(current, feature);
    return (
      currentValue !== undefined &&
      rows.some(
        (row) => directionFeature(row.direction, feature) === currentValue,
      )
    );
  });
  return { matches, failures: [] };
}

function directionFeature(
  direction: GenerationCandidateDirection,
  feature: string,
): string | undefined {
  const value = feature === "angle" ? direction.angle : direction.hook;
  return value === undefined ? undefined : normalizeConceptText(value);
}

export async function requirePrompt(
  tx: DatabaseTransaction,
  promptVersionId: PromptVersionId,
): Promise<void> {
  const rows = await tx
    .select({ id: promptVersions.id })
    .from(promptVersions)
    .where(eq(promptVersions.id, promptVersionId))
    .limit(1);
  if (rows.length === 0) {
    throw new NoveltyStateError(
      "prompt_not_found",
      "The novelty decision prompt version does not exist.",
    );
  }
}

export async function evaluateJudge(
  tx: DatabaseTransaction,
  policy: GenerationPolicyConfig,
  judge: NoveltyJudgeResult | undefined,
): Promise<{
  readonly signal: ReturnType<typeof evaluateJudgeConfiguration>["signal"];
  readonly notes: readonly string[];
}> {
  const configured = evaluateJudgeConfiguration(policy, judge);
  if (configured.promptVersionId !== null) {
    await requirePrompt(tx, configured.promptVersionId);
  }
  return configured;
}

function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * MILLISECONDS_PER_DAY);
}
