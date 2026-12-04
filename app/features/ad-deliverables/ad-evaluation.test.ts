import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import {
  adEvaluationCase,
  adEvaluationSlice,
  brandUnsafeImageEvaluation,
  claimsFailingBadgeEvaluation,
  compliantAdEvaluation,
  weakAdEvaluation,
} from "./ad-evaluation";

describe("ad evaluation building blocks", () => {
  it("keeps every labelled evaluation internally consistent with the 0.7 floor", () => {
    for (const evaluation of [
      compliantAdEvaluation,
      brandUnsafeImageEvaluation,
      claimsFailingBadgeEvaluation,
    ]) {
      expect(evaluation.qualityScore >= 0.7).toBe(true);
      expect(evaluation.qualityFloorPassed).toBe(true);
    }
    expect(weakAdEvaluation.qualityScore < 0.7).toBe(true);
    expect(weakAdEvaluation.qualityFloorPassed).toBe(false);
    // The visual failures name rendered-image defects, not copy defects.
    expect(brandUnsafeImageEvaluation.brandSafetyFindings[0]).toMatch(
      /rendered overlay/u,
    );
    expect(claimsFailingBadgeEvaluation.claimsFindings[0]).toMatch(
      /rendered badge/u,
    );
  });

  it("assembles a dataset the shared evaluator contract accepts, per ad kind", () => {
    const strong = adEvaluationCase({
      caseId: "case-strong",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.9,
      semanticDistance: 0.8,
    });
    const retried = adEvaluationCase({
      caseId: "case-retried",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.85,
      semanticDistance: 0.75,
    });
    const dataset = adEvaluationSlice({
      kind: "bof_ad",
      policyId: "00000000-0000-4000-8000-000000000001",
      promptVersionId: "00000000-0000-4000-8000-000000000002",
      noveltyCases: [strong],
      retryBatches: [{ batchId: "batch", attempts: [retried] }],
    });
    expect(dataset.manifest.datasetId).toBe("phase3-bof-ad-synthetic");
    expect(dataset.manifest.kind).toBe("synthetic");
    expect(dataset.configuration.judgePromptVersionId).toBeNull();
    expect(dataset.configuration.policy.quantity.maximumItemsPerRequest).toBe(
      10,
    );
  });

  it("refuses a slice with a duplicate case id", () => {
    const one = adEvaluationCase({
      caseId: "same",
      duplicate: false,
      acceptable: true,
      humanQualityScore: 0.9,
      semanticDistance: 0.8,
    });
    expect(() =>
      adEvaluationSlice({
        kind: "tof_ad",
        policyId: "00000000-0000-4000-8000-000000000001",
        promptVersionId: "00000000-0000-4000-8000-000000000002",
        noveltyCases: [one, one],
        retryBatches: [{ batchId: "batch", attempts: [one] }],
      }),
    ).toThrow(ZodError);
  });
});
