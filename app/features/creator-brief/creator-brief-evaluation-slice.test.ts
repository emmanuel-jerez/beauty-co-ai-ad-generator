import { describe, expect, it } from "vitest";

import { evaluateDataset } from "~/lib/evaluations/evaluate-dataset";

import { creatorBriefEvaluationSlice } from "./creator-brief-evaluation-slice";

describe("creator-brief representative evaluation slice", () => {
  it("is reproducible: the same versioned dataset yields the same report", () => {
    const first = evaluateDataset(creatorBriefEvaluationSlice);
    const second = evaluateDataset(creatorBriefEvaluationSlice);
    expect(second).toEqual(first);
    expect(first.manifest.datasetId).toBe("phase3-creator-brief-synthetic");
    expect(first.resultKey).toBe(second.resultKey);
  });

  it("measures duplicate detection against the labels, including both error kinds", () => {
    const { duplicateDetection } = evaluateDataset(
      creatorBriefEvaluationSlice,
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

  it("rejects the prohibited-claim and unshootable briefs at the policy gate", () => {
    const report = evaluateDataset(creatorBriefEvaluationSlice);
    const byId = new Map(report.cases.map((one) => [one.caseId, one]));
    expect(byId.get("creator-brief-prohibited-claim")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("creator-brief-distinct-weak")?.outcome).toBe(
      "no_acceptable_candidate",
    );
    expect(byId.get("creator-brief-distinct-strong")?.outcome).toBe("novel");
    // The policy accepts the strong distinct brief and — honestly — the
    // labeled false negative the threshold missed.
    expect(report.metrics.qualityAfterFiltering.acceptedByPolicyCount).toBe(2);
    expect(
      report.metrics.qualityAfterFiltering.averageHumanQualityScore,
    ).toBeCloseTo((0.9 + 0.68) / 2, 10);
  });

  it("shows a measured bounded-retry benefit over first-generation acceptance", () => {
    const { retryBenefit } = evaluateDataset(
      creatorBriefEvaluationSlice,
    ).metrics;
    expect(retryBenefit.batchCount).toBe(3);
    expect(retryBenefit.firstGenerationAcceptance.value).toBeCloseTo(1 / 3, 10);
    expect(retryBenefit.boundedRetryAcceptance.value).toBeCloseTo(2 / 3, 10);
    expect(retryBenefit.acceptanceRateBenefit).toBeCloseTo(1 / 3, 10);
  });
});
