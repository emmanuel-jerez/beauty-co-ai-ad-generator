import {
  adEvaluationCase,
  adEvaluationSlice,
  brandUnsafeImageEvaluation,
  claimsFailingBadgeEvaluation,
  weakAdEvaluation,
} from "~/features/ad-deliverables/ad-evaluation";
import type { EvaluationDataset } from "~/lib/evaluations/evaluation.types";

/**
 * The top-of-funnel ad deliverable's representative evaluation slice (plan
 * MR-06): synthetic labels covering semantic and exact duplicates, false
 * positives and negatives, a rendered-badge claims failure, a visual
 * brand-safety failure, a quality-floor failure, and bounded-retry benefit.
 * Cases carry measurements only, never Beauty Co. creative text or image bytes.
 */
export const tofAdEvaluationSlice: EvaluationDataset = adEvaluationSlice({
  kind: "tof_ad",
  policyId: "00000000-0000-4000-8000-000000000301",
  promptVersionId: "00000000-0000-4000-8000-000000000302",
  noveltyCases: [
    // The same "morning mirror moment" hook and composition, reworded.
    adEvaluationCase({
      caseId: "tof-semantic-duplicate",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.81,
      semanticDistance: 0.07,
    }),
    // A republished item caught by the keyed exact-copy cohort.
    adEvaluationCase({
      caseId: "tof-exact-copy",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.79,
      semanticDistance: 0.84,
      exactCopyMatched: true,
    }),
    // A genuinely distinct hook whose copy and raster clear every gate.
    adEvaluationCase({
      caseId: "tof-distinct-strong",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.91,
      semanticDistance: 0.77,
    }),
    // Distinct, but the rendered badge implies a medical outcome.
    adEvaluationCase({
      caseId: "tof-claims-failure",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.52,
      semanticDistance: 0.73,
      qualityEvaluation: claimsFailingBadgeEvaluation,
    }),
    // Distinct, but the raster misspells the product name off-palette.
    adEvaluationCase({
      caseId: "tof-brand-safety-failure",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.48,
      semanticDistance: 0.71,
      qualityEvaluation: brandUnsafeImageEvaluation,
    }),
    // Distinct but illegible overlay and cropped product: quality wins.
    adEvaluationCase({
      caseId: "tof-distinct-weak",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.38,
      semanticDistance: 0.82,
      qualityEvaluation: weakAdEvaluation,
    }),
    // Labeled distinct by a human, flagged by the distance threshold.
    adEvaluationCase({
      caseId: "tof-labeled-false-positive",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.85,
      semanticDistance: 0.15,
    }),
    // Labeled duplicate by a human, missed by the distance threshold.
    adEvaluationCase({
      caseId: "tof-labeled-false-negative",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.69,
      semanticDistance: 0.64,
    }),
  ],
  retryBatches: [
    {
      // A brand-unsafe raster whose bounded retry produced a compliant item.
      batchId: "tof-retry-clears-brand-safety",
      attempts: [
        adEvaluationCase({
          caseId: "tof-retry-clears-brand-safety-1",
          duplicate: false,
          acceptable: false,
          humanQualityScore: 0.5,
          semanticDistance: 0.7,
          qualityEvaluation: brandUnsafeImageEvaluation,
        }),
        adEvaluationCase({
          caseId: "tof-retry-clears-brand-safety-2",
          duplicate: false,
          acceptable: true,
          humanQualityScore: 0.88,
          semanticDistance: 0.75,
        }),
      ],
    },
    {
      batchId: "tof-first-generation-succeeds",
      attempts: [
        adEvaluationCase({
          caseId: "tof-first-generation-succeeds-1",
          duplicate: false,
          acceptable: true,
          humanQualityScore: 0.9,
          semanticDistance: 0.8,
        }),
      ],
    },
    {
      // A duplicate hook retried into another duplicate: retry is bounded,
      // not a guarantee.
      batchId: "tof-retry-stays-duplicate",
      attempts: [
        adEvaluationCase({
          caseId: "tof-retry-stays-duplicate-1",
          duplicate: true,
          acceptable: false,
          humanQualityScore: 0.74,
          semanticDistance: 0.09,
        }),
        adEvaluationCase({
          caseId: "tof-retry-stays-duplicate-2",
          duplicate: true,
          acceptable: false,
          humanQualityScore: 0.71,
          semanticDistance: 0.11,
        }),
      ],
    },
  ],
});
