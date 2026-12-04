import type {
  GenerationPolicyConfig,
  PromptVersionId,
} from "~/schemas/generation-config";

import type {
  CandidateAttemptContext,
  FingerprintMeasurement,
  JudgePolicySignal,
  NoveltyComparisonFailure,
  NoveltyJudgeResult,
} from "./novelty.types";
import { isValidEmbedding } from "./embedding-distance";

export interface JudgeConfigurationEvaluation {
  readonly signal: JudgePolicySignal;
  readonly notes: readonly string[];
  readonly promptVersionId: PromptVersionId | null;
}

export interface PersistedFingerprintMeasurement {
  readonly embedding: readonly number[];
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  readonly distanceFunction: FingerprintMeasurement["space"]["distanceFunction"];
  readonly fingerprintSchemaVersion: string;
}

const JUDGE_PROVENANCE_PREFIXES = [
  "judge_model_route:",
  "judge_prompt_version:",
  "judge_verdict:",
] as const;

function judgeProvenanceNotes(
  judge: NoveltyJudgeResult | undefined,
): readonly string[] {
  return judge === undefined
    ? []
    : [
        `judge_model_route:${judge.modelRouteKey}`,
        `judge_prompt_version:${judge.promptVersionId}`,
        `judge_verdict:${judge.verdict}`,
      ];
}

export function fingerprintMeasurementFailure(
  policy: GenerationPolicyConfig,
  measurement: FingerprintMeasurement,
): "embedding_invalid" | "embedding_space_incompatible" | undefined {
  const expected = policy.novelty.embeddingSpace;
  if (
    measurement.space.model !== expected.model ||
    measurement.space.dimensions !== expected.dimensions ||
    measurement.space.distanceFunction !== expected.distanceFunction ||
    measurement.space.fingerprintSchemaVersion !==
      expected.fingerprintSchemaVersion
  ) {
    return "embedding_space_incompatible";
  }
  return isValidEmbedding(
    measurement.embedding,
    expected.dimensions,
    expected.distanceFunction,
  )
    ? undefined
    : "embedding_invalid";
}

export function persistedFingerprintMatches(
  persisted: PersistedFingerprintMeasurement,
  measurement: FingerprintMeasurement,
): boolean {
  return (
    persisted.embeddingModel === measurement.space.model &&
    persisted.embeddingDimensions === measurement.space.dimensions &&
    persisted.distanceFunction === measurement.space.distanceFunction &&
    persisted.fingerprintSchemaVersion ===
      measurement.space.fingerprintSchemaVersion &&
    persisted.embedding.length === measurement.embedding.length &&
    persisted.embedding.every((value, index) => {
      const expected = measurement.embedding[index];
      return expected !== undefined && Math.abs(value - expected) <= 0.000_01;
    })
  );
}

/** Validates that a supplied judge result came from the policy-pinned route. */
export function evaluateJudgeConfiguration(
  policy: GenerationPolicyConfig,
  judge: NoveltyJudgeResult | undefined,
): JudgeConfigurationEvaluation {
  const configured = policy.novelty.judgeModelRouteKey;
  const notes = judgeProvenanceNotes(judge);
  if (configured === undefined && judge === undefined) {
    return {
      signal: { status: "not_configured" },
      notes: [],
      promptVersionId: null,
    };
  }
  if (configured === undefined || judge === undefined) {
    return {
      signal: { status: "unavailable", failure: "judge_unavailable" },
      notes,
      promptVersionId: null,
    };
  }
  if (judge.modelRouteKey !== configured) {
    return {
      signal: {
        status: "unavailable",
        failure: "judge_configuration_mismatch",
      },
      notes,
      promptVersionId: null,
    };
  }
  return {
    signal: { status: "available", verdict: judge.verdict },
    notes,
    promptVersionId: judge.promptVersionId,
  };
}

/** Replays must carry the exact same optional judge measurement. */
export function judgeResultMatchesEvidence(
  judge: NoveltyJudgeResult | undefined,
  evidenceNotes: readonly string[],
): boolean {
  const persisted = evidenceNotes.filter((note) =>
    JUDGE_PROVENANCE_PREFIXES.some((prefix) => note.startsWith(prefix)),
  );
  const expected = judgeProvenanceNotes(judge);
  return (
    persisted.length === expected.length &&
    persisted.every((note, index) => note === expected[index])
  );
}

/** Rejects contradictory quality facts instead of choosing one as authority. */
export function qualityConsistencyFailures(
  policy: GenerationPolicyConfig,
  evaluation: CandidateAttemptContext["evaluation"],
): NoveltyComparisonFailure[] {
  if (evaluation === null) return ["quality_evaluation_unavailable"];
  const expected =
    evaluation.qualityScore >= policy.quality.minimumQualityScore;
  return evaluation.qualityFloorPassed === expected
    ? []
    : ["quality_evaluation_inconsistent"];
}
