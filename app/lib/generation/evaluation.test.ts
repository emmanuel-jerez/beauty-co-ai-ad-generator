import { describe, expect, it } from "vitest";

import {
  generationEvaluationSchema,
  type GenerationEvaluation,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
} from "~/schemas/generation-config";

import { generationEvaluationClearsGate } from "./evaluation";

const V1 = configVersionLabelSchema.parse("v1");
const POLICY = generationPolicyConfigSchema.parse({
  attemptBudget: 1,
  novelty: {
    embeddingSpace: {
      model: "embedding-test",
      dimensions: 2,
      distanceFunction: "cosine",
      fingerprintSchemaVersion: V1,
    },
    semanticDistanceThreshold: 0.2,
    comparisonFeatures: ["angle", "hook"],
  },
  quality: { minimumQualityScore: 0.7 },
  retention: {
    outputRetentionDays: 30,
    fingerprintRetentionDays: 180,
    exactCopyProtectionDays: 365,
  },
  budgets: {
    perUserConcurrentWorkflows: 5,
    perUserDailyWorkflows: 20,
  },
  quantity: { maximumItemsPerRequest: 10 },
});
const PASSING = generationEvaluationSchema.parse({
  qualityScore: 0.9,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
});

function withEvaluation(
  overrides: Partial<GenerationEvaluation>,
): GenerationEvaluation {
  return generationEvaluationSchema.parse({ ...PASSING, ...overrides });
}

describe("governed generation evaluation gate", () => {
  it.each([
    ["the provider-declared quality floor", { qualityFloorPassed: false }],
    ["the application-owned numeric floor", { qualityScore: 0.69 }],
    ["visual or textual brand safety", { brandSafetyPassed: false }],
    ["claims compliance", { claimsCompliancePassed: false }],
  ] as const)("rejects an output that fails %s", (_label, overrides) => {
    expect(
      generationEvaluationClearsGate(withEvaluation(overrides), POLICY),
    ).toBe(false);
  });

  it("accepts only when every governed evaluation dimension passes", () => {
    expect(generationEvaluationClearsGate(PASSING, POLICY)).toBe(true);
  });
});
