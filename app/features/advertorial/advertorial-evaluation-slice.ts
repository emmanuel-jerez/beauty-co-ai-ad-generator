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
} from "~/lib/evaluations/evaluation.types";

/**
 * The advertorial deliverable's representative evaluation slice (plan MR-05):
 * a versioned synthetic dataset the shared MR-03 evaluator measures the
 * feature's policy against, covering the labels the phase requires — semantic
 * and exact duplicates, false positives and negatives, a claims-compliance
 * failure, a quality-floor failure, and bounded-retry benefit. Labels are
 * synthetic and the cases carry measurements only, never Beauty Co. creative
 * text; the human-labeled held-out corpus stays in its approved private
 * boundary and arrives with MR-07 (DISC-P3-12).
 */
const VERSION_ONE = configVersionLabelSchema.parse("v1");

const compliantEvaluation: GenerationEvaluation = {
  qualityScore: 0.86,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

/** Internally consistent: the floor passed, and only the claims gate failed. */
const claimsFailingEvaluation: GenerationEvaluation = {
  ...compliantEvaluation,
  qualityScore: 0.82,
  claimsCompliancePassed: false,
  claimsFindings: ["Implies a medical cure the claim rules prohibit."],
};

const weakNarrativeEvaluation: GenerationEvaluation = {
  ...compliantEvaluation,
  qualityScore: 0.45,
  qualityFloorPassed: false,
};

const advertorialPolicy: GenerationPolicyConfig = {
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

function advertorialCase(input: {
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
      qualityEvaluation: input.qualityEvaluation ?? compliantEvaluation,
    },
  };
}

export const advertorialEvaluationSlice: EvaluationDataset =
  evaluationDatasetSchema.parse({
    manifest: {
      datasetId: "phase3-advertorial-synthetic",
      datasetVersion: VERSION_ONE,
      schemaVersion: "evaluation-dataset-v1",
      kind: "synthetic",
      labelProvenance: "synthetic",
    },
    configuration: {
      generationPolicyId: generationPolicyIdSchema.parse(
        "00000000-0000-4000-8000-000000000101",
      ),
      policyVersion: VERSION_ONE,
      policy: advertorialPolicy,
      promptVersionId: promptVersionIdSchema.parse(
        "00000000-0000-4000-8000-000000000102",
      ),
      judgePromptVersionId: null,
    },
    noveltyCases: [
      // The same barrier-repair story angle resubmitted in new words.
      advertorialCase({
        caseId: "advertorial-semantic-duplicate",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.82,
        semanticDistance: 0.08,
      }),
      // A verbatim republication caught by the keyed exact-copy cohort.
      advertorialCase({
        caseId: "advertorial-exact-copy",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.8,
        semanticDistance: 0.85,
        exactCopyMatched: true,
      }),
      // A genuinely distinct narrative that clears every gate.
      advertorialCase({
        caseId: "advertorial-distinct-strong",
        duplicate: false,
        acceptable: true,
        humanQualityScore: 0.92,
        semanticDistance: 0.78,
      }),
      // Distinct but compliance-unsafe: the claims gate must win.
      advertorialCase({
        caseId: "advertorial-claims-failure",
        duplicate: false,
        acceptable: false,
        humanQualityScore: 0.55,
        semanticDistance: 0.74,
        qualityEvaluation: claimsFailingEvaluation,
      }),
      // Distinct but weak prose: novelty never outranks the quality floor.
      advertorialCase({
        caseId: "advertorial-distinct-weak",
        duplicate: false,
        acceptable: false,
        humanQualityScore: 0.4,
        semanticDistance: 0.8,
        qualityEvaluation: weakNarrativeEvaluation,
      }),
      // Labeled distinct by a human, flagged by the distance threshold.
      advertorialCase({
        caseId: "advertorial-labeled-false-positive",
        duplicate: false,
        acceptable: true,
        humanQualityScore: 0.84,
        semanticDistance: 0.16,
      }),
      // Labeled duplicate by a human, missed by the distance threshold.
      advertorialCase({
        caseId: "advertorial-labeled-false-negative",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.7,
        semanticDistance: 0.66,
      }),
    ],
    retryBatches: [
      {
        // A claims rejection whose bounded retry produced a compliant version.
        batchId: "advertorial-retry-clears-claims",
        attempts: [
          advertorialCase({
            caseId: "advertorial-retry-clears-claims-1",
            duplicate: false,
            acceptable: false,
            humanQualityScore: 0.6,
            semanticDistance: 0.7,
            qualityEvaluation: claimsFailingEvaluation,
          }),
          advertorialCase({
            caseId: "advertorial-retry-clears-claims-2",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.88,
            semanticDistance: 0.76,
          }),
        ],
      },
      {
        batchId: "advertorial-first-generation-succeeds",
        attempts: [
          advertorialCase({
            caseId: "advertorial-first-generation-succeeds-1",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.9,
            semanticDistance: 0.81,
          }),
        ],
      },
      {
        // A duplicate direction retried into another duplicate: retry is
        // bounded, not a guarantee.
        batchId: "advertorial-retry-stays-duplicate",
        attempts: [
          advertorialCase({
            caseId: "advertorial-retry-stays-duplicate-1",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.75,
            semanticDistance: 0.1,
          }),
          advertorialCase({
            caseId: "advertorial-retry-stays-duplicate-2",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.72,
            semanticDistance: 0.12,
          }),
        ],
      },
    ],
  });
