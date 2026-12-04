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

import type { AdDeliverableKind } from "./ad-deliverables.types";

/**
 * The shared building blocks of the two ad deliverables' representative
 * evaluation slices (plan MR-06). Each slice is a versioned synthetic dataset
 * the shared MR-03 evaluator measures the feature's policy against; the cases
 * carry measurements and synthetic labels only, never Beauty Co. creative text or
 * image bytes. The human-labeled held-out corpus stays in its approved private
 * boundary and arrives with MR-07 (DISC-P3-12).
 *
 * Image suitability is what distinguishes these slices from the text ones:
 * the quality evaluation the kernel records for an ad covers the generated
 * rasters as well as the copy (rendered text, product depiction, legibility),
 * so the labelled failures below name visual defects.
 */
export const AD_EVALUATION_VERSION = configVersionLabelSchema.parse("v1");

export const compliantAdEvaluation: GenerationEvaluation = {
  qualityScore: 0.87,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

/** Internally consistent: the floor passed, and only the visual brand gate failed. */
export const brandUnsafeImageEvaluation: GenerationEvaluation = {
  ...compliantAdEvaluation,
  qualityScore: 0.8,
  brandSafetyPassed: false,
  brandSafetyFindings: [
    "The rendered overlay misspells the product name and uses an off-palette colour.",
  ],
};

/** The floor passed, and only the claims gate failed on a rendered badge. */
export const claimsFailingBadgeEvaluation: GenerationEvaluation = {
  ...compliantAdEvaluation,
  qualityScore: 0.83,
  claimsCompliancePassed: false,
  claimsFindings: [
    "The rendered badge implies a medical outcome the claim rules prohibit.",
  ],
};

/** Weak creative: illegible overlay text and a cropped product. */
export const weakAdEvaluation: GenerationEvaluation = {
  ...compliantAdEvaluation,
  qualityScore: 0.42,
  qualityFloorPassed: false,
};

export const adEvaluationPolicy: GenerationPolicyConfig = {
  attemptBudget: 3,
  novelty: {
    embeddingSpace: {
      model: "synthetic-embedding-model",
      dimensions: 2,
      distanceFunction: "cosine",
      fingerprintSchemaVersion: AD_EVALUATION_VERSION,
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

export function adEvaluationCase(input: {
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
      qualityEvaluation: input.qualityEvaluation ?? compliantAdEvaluation,
    },
  };
}

/** Assemble and validate one ad deliverable's versioned synthetic dataset. */
export function adEvaluationSlice(input: {
  readonly kind: AdDeliverableKind;
  readonly policyId: string;
  readonly promptVersionId: string;
  readonly noveltyCases: readonly EvaluationCase[];
  readonly retryBatches: EvaluationDataset["retryBatches"];
}): EvaluationDataset {
  return evaluationDatasetSchema.parse({
    manifest: {
      datasetId: `phase3-${input.kind.replace("_", "-")}-synthetic`,
      datasetVersion: AD_EVALUATION_VERSION,
      schemaVersion: "evaluation-dataset-v1",
      kind: "synthetic",
      labelProvenance: "synthetic",
    },
    configuration: {
      generationPolicyId: generationPolicyIdSchema.parse(input.policyId),
      policyVersion: AD_EVALUATION_VERSION,
      policy: adEvaluationPolicy,
      promptVersionId: promptVersionIdSchema.parse(input.promptVersionId),
      judgePromptVersionId: null,
    },
    noveltyCases: input.noveltyCases,
    retryBatches: input.retryBatches,
  });
}
