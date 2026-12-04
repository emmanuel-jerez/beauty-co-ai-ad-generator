import type { GenerationEvaluation } from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyIdSchema,
  promptVersionIdSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";

import {
  evaluationDatasetSchema,
  type EvaluationCase,
  type EvaluationDataset,
} from "./evaluation.types";

const VERSION_ONE = configVersionLabelSchema.parse("v1");
const passingEvaluation: GenerationEvaluation = {
  qualityScore: 0.85,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};
const failingEvaluation: GenerationEvaluation = {
  ...passingEvaluation,
  qualityScore: 0.4,
  qualityFloorPassed: false,
};

const policy: GenerationPolicyConfig = {
  attemptBudget: 3,
  novelty: {
    embeddingSpace: {
      model: "synthetic-embedding-model",
      dimensions: 2,
      distanceFunction: "cosine",
      fingerprintSchemaVersion: VERSION_ONE,
    },
    semanticDistanceThreshold: 0.2,
    comparisonFeatures: ["angle", "hook"],
  },
  quality: { minimumQualityScore: 0.7 },
  retention: {
    outputRetentionDays: 30,
    fingerprintRetentionDays: 180,
    exactCopyProtectionDays: 365,
  },
  budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
  quantity: { maximumItemsPerRequest: 10 },
};

function evaluationCase(input: {
  readonly caseId: string;
  readonly duplicate: boolean;
  readonly acceptable: boolean;
  readonly humanQualityScore: number;
  readonly semanticDistance: number | null;
  readonly exactCopyMatched?: boolean;
  readonly qualityEvaluation?: GenerationEvaluation;
}): EvaluationCase {
  return {
    caseId: input.caseId,
    label: {
      duplicate: input.duplicate,
      acceptable: input.acceptable,
      qualityScore: input.humanQualityScore,
    },
    measurements: {
      semanticDistance: input.semanticDistance,
      exactCopyMatched: input.exactCopyMatched ?? false,
      judgeVerdict: null,
      structuredFeatureMatches: [],
      qualityEvaluation: input.qualityEvaluation ?? passingEvaluation,
    },
  };
}

const semanticDuplicate = evaluationCase({
  caseId: "semantic-duplicate",
  duplicate: true,
  acceptable: false,
  humanQualityScore: 0.8,
  semanticDistance: 0.1,
});
const exactDuplicate = evaluationCase({
  caseId: "exact-duplicate",
  duplicate: true,
  acceptable: false,
  humanQualityScore: 0.8,
  semanticDistance: 0.9,
  exactCopyMatched: true,
});
const distinctStrong = evaluationCase({
  caseId: "distinct-strong",
  duplicate: false,
  acceptable: true,
  humanQualityScore: 0.9,
  semanticDistance: 0.8,
});
const distinctWeak = evaluationCase({
  caseId: "distinct-weak",
  duplicate: false,
  acceptable: false,
  humanQualityScore: 0.4,
  semanticDistance: 0.8,
  qualityEvaluation: failingEvaluation,
});
const falsePositive = evaluationCase({
  caseId: "labeled-false-positive",
  duplicate: false,
  acceptable: true,
  humanQualityScore: 0.8,
  semanticDistance: 0.15,
});
const falseNegative = evaluationCase({
  caseId: "labeled-false-negative",
  duplicate: true,
  acceptable: false,
  humanQualityScore: 0.7,
  semanticDistance: 0.7,
});

export const syntheticEvaluationDataset: EvaluationDataset =
  evaluationDatasetSchema.parse({
    manifest: {
      datasetId: "phase3-novelty-synthetic",
      datasetVersion: VERSION_ONE,
      schemaVersion: "evaluation-dataset-v1",
      kind: "synthetic",
      labelProvenance: "synthetic",
    },
    configuration: {
      generationPolicyId: generationPolicyIdSchema.parse(
        "00000000-0000-4000-8000-000000000003",
      ),
      policyVersion: VERSION_ONE,
      policy,
      promptVersionId: promptVersionIdSchema.parse(
        "00000000-0000-4000-8000-000000000004",
      ),
      judgePromptVersionId: null,
    },
    noveltyCases: [
      semanticDuplicate,
      exactDuplicate,
      distinctStrong,
      distinctWeak,
      falsePositive,
      falseNegative,
    ],
    retryBatches: [
      {
        batchId: "retry-improves",
        attempts: [
          evaluationCase({
            caseId: "retry-improves-1",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.8,
            semanticDistance: 0.1,
          }),
          evaluationCase({
            caseId: "retry-improves-2",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.9,
            semanticDistance: 0.8,
          }),
        ],
      },
      {
        batchId: "first-generation-succeeds",
        attempts: [
          evaluationCase({
            caseId: "first-generation-succeeds-1",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.9,
            semanticDistance: 0.8,
          }),
        ],
      },
      {
        batchId: "retry-does-not-improve",
        attempts: [
          evaluationCase({
            caseId: "retry-does-not-improve-1",
            duplicate: false,
            acceptable: false,
            humanQualityScore: 0.4,
            semanticDistance: 0.8,
            qualityEvaluation: failingEvaluation,
          }),
          evaluationCase({
            caseId: "retry-does-not-improve-2",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.7,
            semanticDistance: 0.8,
          }),
        ],
      },
    ],
  });
