import { describe, expect, it } from "vitest";

import {
  modelRouteKeySchema,
  promptVersionIdSchema,
} from "~/schemas/generation-config";

import { evaluateDataset } from "./evaluate-dataset";
import { evaluationDatasetSchema } from "./evaluation.types";
import { syntheticEvaluationDataset } from "./synthetic-dataset";

describe("evaluation dataset policy runner", () => {
  it("reproducibly measures duplicate errors and post-filter quality", () => {
    const first = evaluateDataset(syntheticEvaluationDataset);
    const second = evaluateDataset(syntheticEvaluationDataset);

    expect(second).toEqual(first);
    expect(first.metrics.duplicateDetection).toEqual({
      caseCount: 6,
      classifiedCount: 6,
      failedUnknownCount: 0,
      truePositiveCount: 2,
      trueNegativeCount: 2,
      falsePositiveCount: 1,
      falseNegativeCount: 1,
      precision: { numerator: 2, denominator: 3, value: 2 / 3 },
      recall: { numerator: 2, denominator: 3, value: 2 / 3 },
      falsePositiveRate: { numerator: 1, denominator: 3, value: 1 / 3 },
      falseNegativeRate: { numerator: 1, denominator: 3, value: 1 / 3 },
    });
    expect(first.metrics.qualityAfterFiltering).toEqual({
      acceptedByPolicyCount: 2,
      averageHumanQualityScore: 0.8,
      humanAcceptanceRate: { numerator: 1, denominator: 2, value: 0.5 },
    });
    expect(JSON.stringify(first)).not.toContain("headline");
    expect(JSON.stringify(first)).not.toContain("prompt content");
  });

  it("measures first-generation acceptance and bounded retry benefit", () => {
    const report = evaluateDataset(syntheticEvaluationDataset);

    expect(report.metrics.retryBenefit).toEqual({
      batchCount: 3,
      firstGenerationAcceptance: {
        numerator: 1,
        denominator: 3,
        value: 1 / 3,
      },
      boundedRetryAcceptance: {
        numerator: 2,
        denominator: 3,
        value: 2 / 3,
      },
      acceptanceRateBenefit: 1 / 3,
    });
  });

  it("uses the versioned policy attempt budget as the retry ceiling", () => {
    const oneAttempt = {
      ...syntheticEvaluationDataset,
      configuration: {
        ...syntheticEvaluationDataset.configuration,
        policy: {
          ...syntheticEvaluationDataset.configuration.policy,
          attemptBudget: 1,
        },
      },
    };
    const report = evaluateDataset(oneAttempt);

    expect(report.metrics.retryBenefit.boundedRetryAcceptance).toEqual(
      report.metrics.retryBenefit.firstGenerationAcceptance,
    );
    expect(report.metrics.retryBenefit.acceptanceRateBenefit).toBe(0);
  });

  it("rejects a held-out corpus without human-label provenance", () => {
    expect(
      evaluationDatasetSchema.safeParse({
        ...syntheticEvaluationDataset,
        manifest: {
          ...syntheticEvaluationDataset.manifest,
          kind: "held_out",
          labelProvenance: "synthetic",
        },
      }).success,
    ).toBe(false);
  });

  it("rejects ambiguous case and retry-batch identities", () => {
    const firstBatch = syntheticEvaluationDataset.retryBatches[0];
    const secondBatch = syntheticEvaluationDataset.retryBatches[1];
    const firstCase = syntheticEvaluationDataset.noveltyCases[0];
    const firstAttempt = firstBatch?.attempts[0];
    expect(firstBatch).toBeDefined();
    expect(secondBatch).toBeDefined();
    expect(firstCase).toBeDefined();
    expect(firstAttempt).toBeDefined();
    if (
      firstBatch === undefined ||
      secondBatch === undefined ||
      firstCase === undefined ||
      firstAttempt === undefined
    ) {
      return;
    }
    expect(
      evaluationDatasetSchema.safeParse({
        ...syntheticEvaluationDataset,
        retryBatches: [
          {
            ...firstBatch,
            attempts: [{ ...firstAttempt, caseId: firstCase.caseId }],
          },
          { ...secondBatch, batchId: firstBatch.batchId },
        ],
      }).success,
    ).toBe(false);
  });

  it("runs a policy-pinned judge and records its prompt version", () => {
    const judgePromptVersionId = promptVersionIdSchema.parse(
      "00000000-0000-4000-8000-000000000007",
    );
    const withJudge = {
      ...syntheticEvaluationDataset,
      configuration: {
        ...syntheticEvaluationDataset.configuration,
        judgePromptVersionId,
        policy: {
          ...syntheticEvaluationDataset.configuration.policy,
          novelty: {
            ...syntheticEvaluationDataset.configuration.policy.novelty,
            judgeModelRouteKey: modelRouteKeySchema.parse("novelty_judge"),
          },
        },
      },
      noveltyCases: syntheticEvaluationDataset.noveltyCases.map(
        (evaluationCase) => ({
          ...evaluationCase,
          measurements: {
            ...evaluationCase.measurements,
            judgeVerdict:
              evaluationCase.caseId === "semantic-duplicate"
                ? "similar"
                : "different",
          },
        }),
      ),
      retryBatches: syntheticEvaluationDataset.retryBatches.map((batch) => ({
        ...batch,
        attempts: batch.attempts.map((attempt) => ({
          ...attempt,
          measurements: {
            ...attempt.measurements,
            judgeVerdict: "different",
          },
        })),
      })),
    };

    const report = evaluateDataset(withJudge);

    expect(report.metrics.duplicateDetection.failedUnknownCount).toBe(0);
    expect(report.resultKey).toContain(judgePromptVersionId);
  });

  it("reports missing configured judge measurements as unclassified failures", () => {
    const withMissingJudge = {
      ...syntheticEvaluationDataset,
      configuration: {
        ...syntheticEvaluationDataset.configuration,
        judgePromptVersionId: promptVersionIdSchema.parse(
          "00000000-0000-4000-8000-000000000008",
        ),
        policy: {
          ...syntheticEvaluationDataset.configuration.policy,
          novelty: {
            ...syntheticEvaluationDataset.configuration.policy.novelty,
            judgeModelRouteKey: modelRouteKeySchema.parse("novelty_judge"),
          },
        },
      },
    };

    const report = evaluateDataset(withMissingJudge);

    expect(report.metrics.duplicateDetection).toMatchObject({
      classifiedCount: 0,
      failedUnknownCount: 6,
      precision: { denominator: 0, value: null },
      recall: { denominator: 0, value: null },
    });
    expect(report.metrics.qualityAfterFiltering).toEqual({
      acceptedByPolicyCount: 0,
      averageHumanQualityScore: null,
      humanAcceptanceRate: { numerator: 0, denominator: 0, value: null },
    });
  });

  it("fails an unconfigured judge result instead of silently using it", () => {
    const [firstCase, ...remainingCases] =
      syntheticEvaluationDataset.noveltyCases;
    expect(firstCase).toBeDefined();
    if (firstCase === undefined) return;
    const unexpectedJudgeResult = {
      ...syntheticEvaluationDataset,
      noveltyCases: [
        {
          ...firstCase,
          measurements: {
            ...firstCase.measurements,
            judgeVerdict: "different",
          },
        },
        ...remainingCases,
      ],
    };

    expect(
      evaluateDataset(unexpectedJudgeResult).metrics.duplicateDetection
        .failedUnknownCount,
    ).toBe(1);
  });

  it("fails closed on the same contradictory quality facts as the live service", () => {
    const [firstCase, ...remainingCases] =
      syntheticEvaluationDataset.noveltyCases;
    expect(firstCase).toBeDefined();
    if (firstCase === undefined) return;
    const contradictoryQuality = {
      ...syntheticEvaluationDataset,
      noveltyCases: [
        {
          ...firstCase,
          measurements: {
            ...firstCase.measurements,
            qualityEvaluation: {
              ...firstCase.measurements.qualityEvaluation,
              qualityScore: 0.6,
              qualityFloorPassed: true,
            },
          },
        },
        ...remainingCases,
      ],
    };

    const report = evaluateDataset(contradictoryQuality);

    expect(report.cases[0]?.outcome).toBe("failed_unknown");
    expect(report.metrics.duplicateDetection.failedUnknownCount).toBe(1);
  });
});
