import { describe, expect, it } from "vitest";

import { evaluateDataset } from "~/lib/evaluations/evaluate-dataset";

import { advertorialEvaluationSlice } from "./advertorial-evaluation-slice";

describe("advertorial representative evaluation slice", () => {
  it("is reproducible: the same versioned dataset yields the same report", () => {
    const first = evaluateDataset(advertorialEvaluationSlice);
    const second = evaluateDataset(advertorialEvaluationSlice);
    expect(second).toEqual(first);
    expect(first.manifest.datasetId).toBe("phase3-advertorial-synthetic");
    expect(first.resultKey).toBe(second.resultKey);
  });

  it("measures duplicate detection against the labels, including both error kinds", () => {
    const { duplicateDetection } = evaluateDataset(
      advertorialEvaluationSlice,
    ).metrics;
    expect(duplicateDetection.caseCount).toBe(7);
    expect(duplicateDetection.failedUnknownCount).toBe(0);
    expect(duplicateDetection.truePositiveCount).toBe(2);
    expect(duplicateDetection.falsePositiveCount).toBe(1);
    expect(duplicateDetection.falseNegativeCount).toBe(1);
    expect(duplicateDetection.trueNegativeCount).toBe(3);
    expect(duplicateDetection.precision.value).toBeCloseTo(2 / 3, 10);
    expect(duplicateDetection.recall.value).toBeCloseTo(2 / 3, 10);
  });

  it("rejects the claims-failing and weak advertorials at the policy gate", () => {
    const report = evaluateDataset(advertorialEvaluationSlice);
    const byId = new Map(report.cases.map((one) => [one.caseId, one]));
    expect(byId.get("advertorial-claims-failure")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("advertorial-distinct-weak")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("advertorial-distinct-strong")?.outcome).toBe("novel");
    // The policy accepts the strong distinct case and — honestly — the
    // labeled false negative the threshold missed; the claims and quality
    // failures never pass.
    expect(report.metrics.qualityAfterFiltering.acceptedByPolicyCount).toBe(2);
    expect(
      report.metrics.qualityAfterFiltering.averageHumanQualityScore,
    ).toBeCloseTo((0.92 + 0.7) / 2, 10);
  });

  it("shows a measured bounded-retry benefit over first-generation acceptance", () => {
    const { retryBenefit } = evaluateDataset(
      advertorialEvaluationSlice,
    ).metrics;
    expect(retryBenefit.batchCount).toBe(3);
    expect(retryBenefit.firstGenerationAcceptance.value).toBeCloseTo(1 / 3, 10);
    expect(retryBenefit.boundedRetryAcceptance.value).toBeCloseTo(2 / 3, 10);
    expect(retryBenefit.acceptanceRateBenefit).toBeCloseTo(1 / 3, 10);
  });
});
