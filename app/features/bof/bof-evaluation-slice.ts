import {
  adEvaluationCase,
  adEvaluationSlice,
  brandUnsafeImageEvaluation,
  claimsFailingBadgeEvaluation,
  weakAdEvaluation,
} from "~/features/ad-deliverables/ad-evaluation";
import type { EvaluationDataset } from "~/lib/evaluations/evaluation.types";

/**
 * The bottom-of-funnel ad deliverable's representative evaluation slice (plan
 * MR-06): synthetic labels covering semantic and exact duplicates, false
 * positives and negatives, a rendered-badge claims failure, a visual
 * brand-safety failure, a quality-floor failure, and bounded-retry benefit.
 * Cases carry measurements only, never Beauty Co. creative text or image bytes.
 */
export const bofAdEvaluationSlice: EvaluationDataset = adEvaluationSlice({
  kind: "bof_ad",
  policyId: "00000000-0000-4000-8000-000000000401",
  promptVersionId: "00000000-0000-4000-8000-000000000402",
  noveltyCases: [
    // The same "bundle value" argument and hero composition, reworded.
    adEvaluationCase({
      caseId: "bof-semantic-duplicate",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.8,
      semanticDistance: 0.06,
    }),
    // A republished static caught by the keyed exact-copy cohort.
    adEvaluationCase({
      caseId: "bof-exact-copy",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.78,
      semanticDistance: 0.86,
      exactCopyMatched: true,
    }),
    // A genuinely distinct objection-handling item that clears every gate.
    adEvaluationCase({
      caseId: "bof-distinct-strong",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.93,
      semanticDistance: 0.79,
    }),
    // Distinct, but the rendered badge implies a medical outcome.
    adEvaluationCase({
      caseId: "bof-claims-failure",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.51,
      semanticDistance: 0.72,
      qualityEvaluation: claimsFailingBadgeEvaluation,
    }),
    // Distinct, but the offer overlay misspells the product name off-palette.
    adEvaluationCase({
      caseId: "bof-brand-safety-failure",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.47,
      semanticDistance: 0.7,
      qualityEvaluation: brandUnsafeImageEvaluation,
    }),
    // Distinct but an illegible offer and a cropped product: quality wins.
    adEvaluationCase({
      caseId: "bof-distinct-weak",
      duplicate: false,
      acceptable: false,
      humanQualityScore: 0.36,
      semanticDistance: 0.83,
      qualityEvaluation: weakAdEvaluation,
    }),
    // Labeled distinct by a human, flagged by the distance threshold.
    adEvaluationCase({
      caseId: "bof-labeled-false-positive",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.86,
      semanticDistance: 0.14,
    }),
    // Labeled duplicate by a human, missed by the distance threshold.
    adEvaluationCase({
      caseId: "bof-labeled-false-negative",
      duplicate: true,
      acceptable: false,
      humanQualityScore: 0.68,
      semanticDistance: 0.63,
    }),
  ],
  retryBatches: [
    {
      // A rendered-badge claims failure whose bounded retry produced a
      // compliant item.
      batchId: "bof-retry-clears-claims",
      attempts: [
        adEvaluationCase({
          caseId: "bof-retry-clears-claims-1",
          duplicate: false,
          acceptable: false,
          humanQualityScore: 0.55,
          semanticDistance: 0.71,
          qualityEvaluation: claimsFailingBadgeEvaluation,
        }),
        adEvaluationCase({
          caseId: "bof-retry-clears-claims-2",
          duplicate: false,
          acceptable: true,
          humanQualityScore: 0.89,
          semanticDistance: 0.76,
        }),
      ],
    },
    {
      batchId: "bof-first-generation-succeeds",
      attempts: [
        adEvaluationCase({
          caseId: "bof-first-generation-succeeds-1",
          duplicate: false,
          acceptable: true,
          humanQualityScore: 0.92,
          semanticDistance: 0.81,
        }),
      ],
    },
    {
      // A duplicate argument retried into another duplicate: retry is
      // bounded, not a guarantee.
      batchId: "bof-retry-stays-duplicate",
      attempts: [
        adEvaluationCase({
          caseId: "bof-retry-stays-duplicate-1",
          duplicate: true,
          acceptable: false,
          humanQualityScore: 0.73,
          semanticDistance: 0.08,
        }),
        adEvaluationCase({
          caseId: "bof-retry-stays-duplicate-2",
          duplicate: true,
          acceptable: false,
          humanQualityScore: 0.7,
          semanticDistance: 0.1,
        }),
      ],
    },
  ],
});
