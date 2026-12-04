import { z } from "zod";

import { generationEvaluationSchema } from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
  generationPolicyIdSchema,
  promptVersionIdSchema,
} from "~/schemas/generation-config";
import type { NoveltyOutcome } from "~/schemas/novelty";

const boundedIdentifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);

const humanLabelSchema = z
  .object({
    duplicate: z.boolean(),
    acceptable: z.boolean(),
    qualityScore: z.number().min(0).max(1),
  })
  .strict();

const evaluationMeasurementsSchema = z
  .object({
    semanticDistance: z.number().min(0).max(2).nullable(),
    exactCopyMatched: z.boolean(),
    judgeVerdict: z.enum(["different", "similar"]).nullable(),
    structuredFeatureMatches: z.array(boundedIdentifierSchema).max(20),
    qualityEvaluation: generationEvaluationSchema,
  })
  .strict();

export const evaluationCaseSchema = z
  .object({
    caseId: boundedIdentifierSchema,
    label: humanLabelSchema,
    measurements: evaluationMeasurementsSchema,
  })
  .strict();

export const evaluationDatasetReferenceSchema = z
  .object({
    datasetId: boundedIdentifierSchema,
    datasetVersion: configVersionLabelSchema,
  })
  .strict();

export const evaluationDatasetSchema = z
  .object({
    manifest: z
      .object({
        datasetId: boundedIdentifierSchema,
        datasetVersion: configVersionLabelSchema,
        schemaVersion: z.literal("evaluation-dataset-v1"),
        kind: z.enum(["synthetic", "held_out"]),
        labelProvenance: z.enum(["synthetic", "human"]),
      })
      .strict(),
    configuration: z
      .object({
        generationPolicyId: generationPolicyIdSchema,
        policyVersion: configVersionLabelSchema,
        policy: generationPolicyConfigSchema,
        promptVersionId: promptVersionIdSchema,
        judgePromptVersionId: promptVersionIdSchema.nullable(),
      })
      .strict(),
    noveltyCases: z.array(evaluationCaseSchema).min(1).max(10_000),
    retryBatches: z
      .array(
        z
          .object({
            batchId: boundedIdentifierSchema,
            attempts: z.array(evaluationCaseSchema).min(1).max(10),
          })
          .strict(),
      )
      .min(1)
      .max(10_000),
  })
  .strict()
  .superRefine((dataset, context) => {
    const judgeConfigured =
      dataset.configuration.policy.novelty.judgeModelRouteKey !== undefined;
    if (
      judgeConfigured !==
      (dataset.configuration.judgePromptVersionId !== null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["configuration", "judgePromptVersionId"],
        message:
          "judgePromptVersionId must be present exactly when the policy configures a judge route",
      });
    }
    if (
      dataset.manifest.kind === "held_out" &&
      dataset.manifest.labelProvenance !== "human"
    ) {
      context.addIssue({
        code: "custom",
        path: ["manifest", "labelProvenance"],
        message: "held-out datasets require human label provenance",
      });
    }
    const caseIds = new Set<string>();
    dataset.noveltyCases.forEach((evaluationCase, index) => {
      if (caseIds.has(evaluationCase.caseId)) {
        context.addIssue({
          code: "custom",
          path: ["noveltyCases", index, "caseId"],
          message: "caseId must be unique across the dataset",
        });
      }
      caseIds.add(evaluationCase.caseId);
    });
    const batchIds = new Set<string>();
    dataset.retryBatches.forEach((batch, batchIndex) => {
      if (batchIds.has(batch.batchId)) {
        context.addIssue({
          code: "custom",
          path: ["retryBatches", batchIndex, "batchId"],
          message: "batchId must be unique across the dataset",
        });
      }
      batchIds.add(batch.batchId);
      batch.attempts.forEach((attempt, attemptIndex) => {
        if (caseIds.has(attempt.caseId)) {
          context.addIssue({
            code: "custom",
            path: [
              "retryBatches",
              batchIndex,
              "attempts",
              attemptIndex,
              "caseId",
            ],
            message: "caseId must be unique across the dataset",
          });
        }
        caseIds.add(attempt.caseId);
      });
    });
  });

export type EvaluationCase = z.infer<typeof evaluationCaseSchema>;
export type EvaluationDataset = z.infer<typeof evaluationDatasetSchema>;
export type EvaluationDatasetManifest = EvaluationDataset["manifest"];

export type EvaluationDatasetReference = z.infer<
  typeof evaluationDatasetReferenceSchema
>;

export interface RateMetric {
  readonly numerator: number;
  readonly denominator: number;
  readonly value: number | null;
}

export interface DuplicateDetectionMetrics {
  readonly caseCount: number;
  readonly classifiedCount: number;
  readonly failedUnknownCount: number;
  readonly truePositiveCount: number;
  readonly trueNegativeCount: number;
  readonly falsePositiveCount: number;
  readonly falseNegativeCount: number;
  readonly precision: RateMetric;
  readonly recall: RateMetric;
  readonly falsePositiveRate: RateMetric;
  readonly falseNegativeRate: RateMetric;
}

export interface QualityAfterFilteringMetrics {
  readonly acceptedByPolicyCount: number;
  readonly averageHumanQualityScore: number | null;
  readonly humanAcceptanceRate: RateMetric;
}

export interface RetryBenefitMetrics {
  readonly batchCount: number;
  readonly firstGenerationAcceptance: RateMetric;
  readonly boundedRetryAcceptance: RateMetric;
  readonly acceptanceRateBenefit: number | null;
}

export interface EvaluatedCaseSummary {
  readonly caseId: string;
  readonly outcome: NoveltyOutcome;
  readonly duplicateDetected: boolean;
  readonly humanDuplicate: boolean;
  readonly humanAcceptable: boolean;
  readonly humanQualityScore: number;
}

export interface EvaluationReport {
  readonly resultSchemaVersion: "evaluation-result-v1";
  readonly evaluatorVersion: "novelty-policy-evaluator-v1";
  readonly resultKey: string;
  readonly manifest: EvaluationDatasetManifest;
  readonly configuration: EvaluationDataset["configuration"];
  readonly metrics: {
    readonly duplicateDetection: DuplicateDetectionMetrics;
    readonly qualityAfterFiltering: QualityAfterFilteringMetrics;
    readonly retryBenefit: RetryBenefitMetrics;
  };
  readonly cases: readonly EvaluatedCaseSummary[];
}
