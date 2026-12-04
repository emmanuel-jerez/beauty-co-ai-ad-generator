import {
  promptVersionIdSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";
import {
  exactCopyCohortIdSchema,
  generationFingerprintIdSchema,
} from "~/schemas/novelty";

import { evaluateNoveltyPolicy } from "~/lib/novelty/novelty-policy";
import { qualityConsistencyFailures } from "~/lib/novelty/novelty-signals";
import type {
  JudgePolicySignal,
  NoveltyPolicyDecision,
} from "~/lib/novelty/novelty.types";

import {
  evaluationDatasetSchema,
  type DuplicateDetectionMetrics,
  type EvaluatedCaseSummary,
  type EvaluationCase,
  type EvaluationDataset,
  type EvaluationReport,
  type QualityAfterFilteringMetrics,
  type RateMetric,
  type RetryBenefitMetrics,
} from "./evaluation.types";

const EVALUATOR_VERSION = "novelty-policy-evaluator-v1";
const EVIDENCE_FINGERPRINT_ID = generationFingerprintIdSchema.parse(
  "00000000-0000-4000-8000-000000000001",
);
const EVIDENCE_COHORT_ID = exactCopyCohortIdSchema.parse(
  "00000000-0000-4000-8000-000000000002",
);

/**
 * Runs the application-owned policy over measurements paired with labels.
 * Inputs intentionally contain no creative text, so reports are safe to keep
 * outside the private corpus boundary.
 */
export function evaluateDataset(input: unknown): EvaluationReport {
  const dataset = evaluationDatasetSchema.parse(input);
  const evaluated = dataset.noveltyCases.map((evaluationCase) =>
    evaluateCase(dataset, evaluationCase),
  );

  return {
    resultSchemaVersion: "evaluation-result-v1",
    evaluatorVersion: EVALUATOR_VERSION,
    resultKey: resultKey(dataset),
    manifest: dataset.manifest,
    configuration: dataset.configuration,
    metrics: {
      duplicateDetection: duplicateDetectionMetrics(evaluated),
      qualityAfterFiltering: qualityAfterFilteringMetrics(evaluated),
      retryBenefit: retryBenefitMetrics(dataset),
    },
    cases: evaluated.map(({ summary }) => summary),
  };
}

interface EvaluatedCase {
  readonly decision: NoveltyPolicyDecision;
  readonly summary: EvaluatedCaseSummary;
}

function evaluateCase(
  dataset: EvaluationDataset,
  evaluationCase: EvaluationCase,
): EvaluatedCase {
  const decision = evaluateNoveltyPolicy({
    stage: "output",
    policy: dataset.configuration.policy,
    nearestMatches:
      evaluationCase.measurements.semanticDistance === null
        ? []
        : [
            {
              fingerprintId: EVIDENCE_FINGERPRINT_ID,
              distance: evaluationCase.measurements.semanticDistance,
            },
          ],
    exactCopy: {
      status: "available",
      comparisons: [
        {
          cohortId: EVIDENCE_COHORT_ID,
          matched: evaluationCase.measurements.exactCopyMatched,
        },
      ],
    },
    judge: judgeSignal(
      dataset.configuration.policy,
      evaluationCase.measurements.judgeVerdict,
    ),
    quality: {
      status: "available",
      evaluation: evaluationCase.measurements.qualityEvaluation,
    },
    reservation: "already_held",
    structuredFeatureMatches:
      evaluationCase.measurements.structuredFeatureMatches,
    failures: qualityConsistencyFailures(
      dataset.configuration.policy,
      evaluationCase.measurements.qualityEvaluation,
    ),
    provenanceNotes: [
      `evaluation_dataset:${dataset.manifest.datasetId}@${dataset.manifest.datasetVersion}`,
      `evaluation_policy:${dataset.configuration.generationPolicyId}@${dataset.configuration.policyVersion}`,
      `prompt_version:${dataset.configuration.promptVersionId}`,
      ...(dataset.configuration.judgePromptVersionId === null
        ? []
        : [
            `judge_prompt_version:${promptVersionIdSchema.parse(
              dataset.configuration.judgePromptVersionId,
            )}`,
          ]),
    ],
  });
  return {
    decision,
    summary: {
      caseId: evaluationCase.caseId,
      outcome: decision.outcome,
      duplicateDetected: decision.duplicateDetected,
      humanDuplicate: evaluationCase.label.duplicate,
      humanAcceptable: evaluationCase.label.acceptable,
      humanQualityScore: evaluationCase.label.qualityScore,
    },
  };
}

function judgeSignal(
  policy: GenerationPolicyConfig,
  verdict: "different" | "similar" | null,
): JudgePolicySignal {
  const configured = policy.novelty.judgeModelRouteKey !== undefined;
  if (!configured && verdict === null) return { status: "not_configured" };
  if (!configured) {
    return {
      status: "unavailable",
      failure: "judge_configuration_mismatch",
    };
  }
  return verdict === null
    ? { status: "unavailable", failure: "judge_unavailable" }
    : { status: "available", verdict };
}

function duplicateDetectionMetrics(
  evaluated: readonly EvaluatedCase[],
): DuplicateDetectionMetrics {
  let truePositiveCount = 0;
  let trueNegativeCount = 0;
  let falsePositiveCount = 0;
  let falseNegativeCount = 0;
  let failedUnknownCount = 0;

  for (const item of evaluated) {
    if (item.decision.outcome === "failed_unknown") {
      failedUnknownCount += 1;
      continue;
    }
    if (item.summary.humanDuplicate && item.decision.duplicateDetected) {
      truePositiveCount += 1;
    } else if (
      !item.summary.humanDuplicate &&
      !item.decision.duplicateDetected
    ) {
      trueNegativeCount += 1;
    } else if (item.decision.duplicateDetected) {
      falsePositiveCount += 1;
    } else {
      falseNegativeCount += 1;
    }
  }

  return {
    caseCount: evaluated.length,
    classifiedCount: evaluated.length - failedUnknownCount,
    failedUnknownCount,
    truePositiveCount,
    trueNegativeCount,
    falsePositiveCount,
    falseNegativeCount,
    precision: rate(truePositiveCount, truePositiveCount + falsePositiveCount),
    recall: rate(truePositiveCount, truePositiveCount + falseNegativeCount),
    falsePositiveRate: rate(
      falsePositiveCount,
      falsePositiveCount + trueNegativeCount,
    ),
    falseNegativeRate: rate(
      falseNegativeCount,
      falseNegativeCount + truePositiveCount,
    ),
  };
}

function qualityAfterFilteringMetrics(
  evaluated: readonly EvaluatedCase[],
): QualityAfterFilteringMetrics {
  const accepted = evaluated.filter((item) => item.decision.accepted);
  const humanAcceptedCount = accepted.filter(
    (item) => item.summary.humanAcceptable && !item.summary.humanDuplicate,
  ).length;
  return {
    acceptedByPolicyCount: accepted.length,
    averageHumanQualityScore:
      accepted.length === 0
        ? null
        : accepted.reduce(
            (total, item) => total + item.summary.humanQualityScore,
            0,
          ) / accepted.length,
    humanAcceptanceRate: rate(humanAcceptedCount, accepted.length),
  };
}

function retryBenefitMetrics(dataset: EvaluationDataset): RetryBenefitMetrics {
  let firstAccepted = 0;
  let boundedAccepted = 0;
  for (const batch of dataset.retryBatches) {
    const attempts = batch.attempts
      .slice(0, dataset.configuration.policy.attemptBudget)
      .map((attempt) => evaluateCase(dataset, attempt));
    const first = attempts[0];
    if (first !== undefined && isHumanAccepted(first)) firstAccepted += 1;
    if (attempts.some(isHumanAccepted)) boundedAccepted += 1;
  }
  const firstRate = rate(firstAccepted, dataset.retryBatches.length);
  const boundedRate = rate(boundedAccepted, dataset.retryBatches.length);
  return {
    batchCount: dataset.retryBatches.length,
    firstGenerationAcceptance: firstRate,
    boundedRetryAcceptance: boundedRate,
    acceptanceRateBenefit:
      firstRate.value === null || boundedRate.value === null
        ? null
        : boundedRate.value - firstRate.value,
  };
}

function isHumanAccepted(item: EvaluatedCase): boolean {
  return (
    item.decision.accepted &&
    item.summary.humanAcceptable &&
    !item.summary.humanDuplicate
  );
}

function rate(numerator: number, denominator: number): RateMetric {
  return {
    numerator,
    denominator,
    value: denominator === 0 ? null : numerator / denominator,
  };
}

function resultKey(dataset: EvaluationDataset): string {
  const judgePrompt =
    dataset.configuration.judgePromptVersionId ?? "judge-not-configured";
  return [
    dataset.manifest.datasetId,
    dataset.manifest.datasetVersion,
    EVALUATOR_VERSION,
    dataset.configuration.generationPolicyId,
    dataset.configuration.policyVersion,
    dataset.configuration.promptVersionId,
    judgePrompt,
  ].join(":");
}
