import { describe, expect, it } from "vitest";

import { evaluateDataset } from "~/lib/evaluations/evaluate-dataset";

import { bofAdEvaluationSlice } from "./bof-evaluation-slice";

describe("bottom-of-funnel ad representative evaluation slice", () => {
  it("is reproducible: the same versioned dataset yields the same report", () => {
    const first = evaluateDataset(bofAdEvaluationSlice);
    const second = evaluateDataset(bofAdEvaluationSlice);
    expect(second).toEqual(first);
    expect(first.manifest.datasetId).toBe("phase3-bof-ad-synthetic");
    expect(first.resultKey).toBe(second.resultKey);
  });

  it("measures duplicate detection against the labels, including both error kinds", () => {
    const { duplicateDetection } =
      evaluateDataset(bofAdEvaluationSlice).metrics;
    expect(duplicateDetection.caseCount).toBe(8);
    expect(duplicateDetection.failedUnknownCount).toBe(0);
    expect(duplicateDetection.truePositiveCount).toBe(2);
    expect(duplicateDetection.falsePositiveCount).toBe(1);
    expect(duplicateDetection.falseNegativeCount).toBe(1);
    expect(duplicateDetection.trueNegativeCount).toBe(4);
    expect(duplicateDetection.precision.value).toBeCloseTo(2 / 3, 10);
    expect(duplicateDetection.recall.value).toBeCloseTo(2 / 3, 10);
  });

  it("rejects visually unsafe, claims-failing, and weak items at the policy gate", () => {
    const report = evaluateDataset(bofAdEvaluationSlice);
    const byId = new Map(report.cases.map((one) => [one.caseId, one]));
    expect(byId.get("bof-brand-safety-failure")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("bof-claims-failure")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("bof-distinct-weak")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("bof-distinct-strong")?.outcome).toBe("novel");
    expect(report.metrics.qualityAfterFiltering.acceptedByPolicyCount).toBe(2);
    expect(
      report.metrics.qualityAfterFiltering.averageHumanQualityScore,
    ).toBeCloseTo((0.93 + 0.68) / 2, 10);
    expect(
      report.metrics.qualityAfterFiltering.humanAcceptanceRate.value,
    ).toBeCloseTo(1 / 2, 10);
  });

  it("shows a measured bounded-retry benefit over first-generation acceptance", () => {
    const { retryBenefit } = evaluateDataset(bofAdEvaluationSlice).metrics;
    expect(retryBenefit.batchCount).toBe(3);
    expect(retryBenefit.firstGenerationAcceptance.value).toBeCloseTo(1 / 3, 10);
    expect(retryBenefit.boundedRetryAcceptance.value).toBeCloseTo(2 / 3, 10);
    expect(retryBenefit.acceptanceRateBenefit).toBeCloseTo(1 / 3, 10);
  });
});
