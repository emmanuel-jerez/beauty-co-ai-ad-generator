import { describe, expect, it } from "vitest";

import {
  configVersionLabelSchema,
  modelRouteKeySchema,
  promptVersionIdSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";

import {
  evaluateJudgeConfiguration,
  fingerprintMeasurementFailure,
  judgeResultMatchesEvidence,
  persistedFingerprintMatches,
  qualityConsistencyFailures,
} from "./novelty-signals";

const policy: GenerationPolicyConfig = {
  attemptBudget: 3,
  novelty: {
    embeddingSpace: {
      model: "embedding-test",
      dimensions: 2,
      distanceFunction: "cosine",
      fingerprintSchemaVersion: configVersionLabelSchema.parse("v1"),
    },
    semanticDistanceThreshold: 0.2,
    comparisonFeatures: [],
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
const configuredRoute = modelRouteKeySchema.parse("novelty_judge");
const promptVersionId = promptVersionIdSchema.parse(
  "00000000-0000-4000-8000-000000000006",
);

describe("novelty judge configuration", () => {
  it("omits the optional judge only when neither policy nor result configures it", () => {
    expect(evaluateJudgeConfiguration(policy, undefined)).toEqual({
      signal: { status: "not_configured" },
      notes: [],
      promptVersionId: null,
    });
  });

  it("fails closed when a configured result or policy is missing", () => {
    expect(
      evaluateJudgeConfiguration(
        {
          ...policy,
          novelty: {
            ...policy.novelty,
            judgeModelRouteKey: configuredRoute,
          },
        },
        undefined,
      ).signal,
    ).toEqual({ status: "unavailable", failure: "judge_unavailable" });
    expect(
      evaluateJudgeConfiguration(policy, {
        modelRouteKey: configuredRoute,
        promptVersionId,
        verdict: "different",
      }).signal,
    ).toEqual({ status: "unavailable", failure: "judge_unavailable" });
  });

  it("rejects a result from another route", () => {
    const configuredPolicy = {
      ...policy,
      novelty: {
        ...policy.novelty,
        judgeModelRouteKey: configuredRoute,
      },
    };
    expect(
      evaluateJudgeConfiguration(configuredPolicy, {
        modelRouteKey: modelRouteKeySchema.parse("another_judge"),
        promptVersionId,
        verdict: "different",
      }).signal,
    ).toEqual({
      status: "unavailable",
      failure: "judge_configuration_mismatch",
    });
  });

  it("preserves the pinned route and prompt on an available result", () => {
    const configuredPolicy = {
      ...policy,
      novelty: {
        ...policy.novelty,
        judgeModelRouteKey: configuredRoute,
      },
    };
    expect(
      evaluateJudgeConfiguration(configuredPolicy, {
        modelRouteKey: configuredRoute,
        promptVersionId,
        verdict: "similar",
      }),
    ).toEqual({
      signal: { status: "available", verdict: "similar" },
      notes: [
        `judge_model_route:${configuredRoute}`,
        `judge_prompt_version:${promptVersionId}`,
        "judge_verdict:similar",
      ],
      promptVersionId,
    });
  });

  it("matches every supplied judge coordinate against persisted evidence", () => {
    const judge = {
      modelRouteKey: configuredRoute,
      promptVersionId,
      verdict: "different" as const,
    };
    const notes = [
      `judge_model_route:${configuredRoute}`,
      `judge_prompt_version:${promptVersionId}`,
      "judge_verdict:different",
    ];

    expect(judgeResultMatchesEvidence(judge, notes)).toBe(true);
    expect(
      judgeResultMatchesEvidence({ ...judge, verdict: "similar" }, notes),
    ).toBe(false);
    expect(judgeResultMatchesEvidence(undefined, notes)).toBe(false);
    expect(judgeResultMatchesEvidence(undefined, [])).toBe(true);
  });
});

describe("fingerprint provenance", () => {
  const measurement = {
    embedding: [1, 0],
    space: policy.novelty.embeddingSpace,
  };

  it("accepts only valid measurements in the policy-pinned space", () => {
    expect(fingerprintMeasurementFailure(policy, measurement)).toBeUndefined();
    expect(
      fingerprintMeasurementFailure(policy, {
        ...measurement,
        space: { ...measurement.space, model: "another-model" },
      }),
    ).toBe("embedding_space_incompatible");
    expect(
      fingerprintMeasurementFailure(policy, {
        ...measurement,
        embedding: [0, 0],
      }),
    ).toBe("embedding_invalid");
  });

  it("matches replay measurements to every persisted space coordinate and vector", () => {
    const persisted = {
      embedding: [1, 0],
      embeddingModel: measurement.space.model,
      embeddingDimensions: measurement.space.dimensions,
      distanceFunction: measurement.space.distanceFunction,
      fingerprintSchemaVersion: measurement.space.fingerprintSchemaVersion,
    };
    expect(persistedFingerprintMatches(persisted, measurement)).toBe(true);
    expect(
      persistedFingerprintMatches(persisted, {
        ...measurement,
        embedding: [0, 1],
      }),
    ).toBe(false);
    expect(
      persistedFingerprintMatches(
        { ...persisted, fingerprintSchemaVersion: "v2" },
        measurement,
      ),
    ).toBe(false);
  });
});

describe("quality consistency", () => {
  it("requires a quality evaluation", () => {
    expect(qualityConsistencyFailures(policy, null)).toEqual([
      "quality_evaluation_unavailable",
    ]);
  });

  it("accepts a floor flag that agrees with the versioned threshold", () => {
    expect(
      qualityConsistencyFailures(policy, {
        qualityScore: 0.7,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      }),
    ).toEqual([]);
  });

  it("fails closed when the score and floor flag contradict", () => {
    expect(
      qualityConsistencyFailures(policy, {
        qualityScore: 0.6,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      }),
    ).toEqual(["quality_evaluation_inconsistent"]);
  });
});
