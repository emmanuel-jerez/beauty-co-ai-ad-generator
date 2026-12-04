import { describe, expect, it } from "vitest";

import { evaluateDataset } from "~/lib/evaluations/evaluate-dataset";

import { tofAdEvaluationSlice } from "./tof-evaluation-slice";

describe("top-of-funnel ad representative evaluation slice", () => {
  it("is reproducible: the same versioned dataset yields the same report", () => {
    const first = evaluateDataset(tofAdEvaluationSlice);
    const second = evaluateDataset(tofAdEvaluationSlice);
    expect(second).toEqual(first);
    expect(first.manifest.datasetId).toBe("phase3-tof-ad-synthetic");
    expect(first.resultKey).toBe(second.resultKey);
  });

  it("measures duplicate detection against the labels, including both error kinds", () => {
    const { duplicateDetection } =
      evaluateDataset(tofAdEvaluationSlice).metrics;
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
    const report = evaluateDataset(tofAdEvaluationSlice);
    const byId = new Map(report.cases.map((one) => [one.caseId, one]));
    expect(byId.get("tof-brand-safety-failure")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("tof-claims-failure")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("tof-distinct-weak")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("tof-distinct-strong")?.outcome).toBe("novel");
    // The policy accepts the strong distinct item and — honestly — the
    // labeled false negative the threshold missed; no visual, claims, or
    // quality failure ever passes.
    expect(report.metrics.qualityAfterFiltering.acceptedByPolicyCount).toBe(2);
    expect(
      report.metrics.qualityAfterFiltering.averageHumanQualityScore,
    ).toBeCloseTo((0.91 + 0.69) / 2, 10);
    expect(
      report.metrics.qualityAfterFiltering.humanAcceptanceRate.value,
    ).toBeCloseTo(1 / 2, 10);
  });

  it("shows a measured bounded-retry benefit over first-generation acceptance", () => {
    const { retryBenefit } = evaluateDataset(tofAdEvaluationSlice).metrics;
    expect(retryBenefit.batchCount).toBe(3);
    expect(retryBenefit.firstGenerationAcceptance.value).toBeCloseTo(1 / 3, 10);
    expect(retryBenefit.boundedRetryAcceptance.value).toBeCloseTo(2 / 3, 10);
    expect(retryBenefit.acceptanceRateBenefit).toBeCloseTo(1 / 3, 10);
  });
});
