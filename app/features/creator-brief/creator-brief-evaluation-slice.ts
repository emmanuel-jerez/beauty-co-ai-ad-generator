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
 * The creator-brief deliverable's representative evaluation slice (plan
 * MR-05): a versioned synthetic dataset the shared MR-03 evaluator measures
 * the feature's policy against — duplicate hooks across briefs, an exact
 * republication, a prohibited-claim script, an unshootable low-quality brief,
 * labeled false positives/negatives, and bounded-retry benefit. Labels are
 * synthetic and measurements carry no creative text; the human-labeled
 * held-out corpus stays in its approved private boundary (DISC-P3-12).
 */
const VERSION_ONE = configVersionLabelSchema.parse("v1");

const compliantEvaluation: GenerationEvaluation = {
  qualityScore: 0.84,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

const prohibitedClaimEvaluation: GenerationEvaluation = {
  ...compliantEvaluation,
  qualityScore: 0.8,
  claimsCompliancePassed: false,
  claimsFindings: [
    "Scripts a prohibited treatment outcome as spoken direction.",
  ],
};

const unshootableBriefEvaluation: GenerationEvaluation = {
  ...compliantEvaluation,
  qualityScore: 0.4,
  qualityFloorPassed: false,
};

const creatorBriefPolicy: GenerationPolicyConfig = {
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

function creatorBriefCase(input: {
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

export const creatorBriefEvaluationSlice: EvaluationDataset =
  evaluationDatasetSchema.parse({
    manifest: {
      datasetId: "phase3-creator-brief-synthetic",
      datasetVersion: VERSION_ONE,
      schemaVersion: "evaluation-dataset-v1",
      kind: "synthetic",
      labelProvenance: "synthetic",
    },
    configuration: {
      generationPolicyId: generationPolicyIdSchema.parse(
        "00000000-0000-4000-8000-000000000201",
      ),
      policyVersion: VERSION_ONE,
      policy: creatorBriefPolicy,
      promptVersionId: promptVersionIdSchema.parse(
        "00000000-0000-4000-8000-000000000202",
      ),
      judgePromptVersionId: null,
    },
    noveltyCases: [
      // The same unboxing hook already reserved by a sibling brief.
      creatorBriefCase({
        caseId: "creator-brief-semantic-duplicate",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.8,
        semanticDistance: 0.09,
      }),
      // A verbatim re-issue caught by the keyed exact-copy cohort.
      creatorBriefCase({
        caseId: "creator-brief-exact-copy",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.78,
        semanticDistance: 0.88,
        exactCopyMatched: true,
      }),
      // A genuinely distinct, shootable brief that clears every gate.
      creatorBriefCase({
        caseId: "creator-brief-distinct-strong",
        duplicate: false,
        acceptable: true,
        humanQualityScore: 0.9,
        semanticDistance: 0.8,
      }),
      // Distinct but scripts a prohibited claim: the claims gate must win.
      creatorBriefCase({
        caseId: "creator-brief-prohibited-claim",
        duplicate: false,
        acceptable: false,
        humanQualityScore: 0.5,
        semanticDistance: 0.72,
        qualityEvaluation: prohibitedClaimEvaluation,
      }),
      // Distinct but not executable by one creator: quality floor wins.
      creatorBriefCase({
        caseId: "creator-brief-distinct-weak",
        duplicate: false,
        acceptable: false,
        humanQualityScore: 0.35,
        semanticDistance: 0.79,
        qualityEvaluation: unshootableBriefEvaluation,
      }),
      // Labeled distinct by a human, flagged by the distance threshold.
      creatorBriefCase({
        caseId: "creator-brief-labeled-false-positive",
        duplicate: false,
        acceptable: true,
        humanQualityScore: 0.83,
        semanticDistance: 0.14,
      }),
      // Labeled duplicate by a human, missed by the distance threshold.
      creatorBriefCase({
        caseId: "creator-brief-labeled-false-negative",
        duplicate: true,
        acceptable: false,
        humanQualityScore: 0.68,
        semanticDistance: 0.62,
      }),
    ],
    retryBatches: [
      {
        // A prohibited-claim rejection whose bounded retry came back compliant.
        batchId: "creator-brief-retry-clears-claims",
        attempts: [
          creatorBriefCase({
            caseId: "creator-brief-retry-clears-claims-1",
            duplicate: false,
            acceptable: false,
            humanQualityScore: 0.55,
            semanticDistance: 0.7,
            qualityEvaluation: prohibitedClaimEvaluation,
          }),
          creatorBriefCase({
            caseId: "creator-brief-retry-clears-claims-2",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.87,
            semanticDistance: 0.75,
          }),
        ],
      },
      {
        batchId: "creator-brief-first-generation-succeeds",
        attempts: [
          creatorBriefCase({
            caseId: "creator-brief-first-generation-succeeds-1",
            duplicate: false,
            acceptable: true,
            humanQualityScore: 0.89,
            semanticDistance: 0.82,
          }),
        ],
      },
      {
        // A duplicate hook retried into another duplicate: bounded, not magic.
        batchId: "creator-brief-retry-stays-duplicate",
        attempts: [
          creatorBriefCase({
            caseId: "creator-brief-retry-stays-duplicate-1",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.7,
            semanticDistance: 0.11,
          }),
          creatorBriefCase({
            caseId: "creator-brief-retry-stays-duplicate-2",
            duplicate: true,
            acceptable: false,
            humanQualityScore: 0.69,
            semanticDistance: 0.13,
          }),
        ],
      },
    ],
  });
