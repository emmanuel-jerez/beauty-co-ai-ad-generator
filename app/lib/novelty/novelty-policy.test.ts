import { describe, expect, it } from "vitest";

import {
  configVersionLabelSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";
import {
  exactCopyCohortIdSchema,
  generationFingerprintIdSchema,
} from "~/schemas/novelty";

import { evaluateNoveltyPolicy } from "./novelty-policy";
import type { NoveltyPolicyInput } from "./novelty.types";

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
    comparisonFeatures: ["angle", "hook"],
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

const fingerprintId = generationFingerprintIdSchema.parse(
  "00000000-0000-4000-8000-000000000001",
);
const cohortId = exactCopyCohortIdSchema.parse(
  "00000000-0000-4000-8000-000000000002",
);

function baseInput(
  overrides: Partial<NoveltyPolicyInput> = {},
): NoveltyPolicyInput {
  return {
    stage: "output",
    policy,
    nearestMatches: [{ fingerprintId, distance: 0.8 }],
    exactCopy: {
      status: "available",
      comparisons: [{ cohortId, matched: false }],
    },
    judge: { status: "not_configured" },
    quality: {
      status: "available",
      evaluation: {
        qualityScore: 0.8,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
    },
    reservation: "already_held",
    structuredFeatureMatches: [],
    ...overrides,
  };
}

describe("novelty policy", () => {
  it("accepts a compatible, reserved candidate that clears every floor", () => {
    expect(evaluateNoveltyPolicy(baseInput())).toMatchObject({
      outcome: "novel",
      accepted: true,
      duplicateDetected: false,
    });
  });

  it.each([
    {
      label: "semantic threshold",
      overrides: { nearestMatches: [{ fingerprintId, distance: 0.1 }] },
      note: "semantic_threshold_match",
    },
    {
      label: "exact copy",
      overrides: {
        exactCopy: {
          status: "available",
          comparisons: [{ cohortId, matched: true }],
        },
      },
      note: "exact_copy_match",
    },
    {
      label: "judge",
      overrides: {
        judge: { status: "available", verdict: "similar" },
      },
      note: "judge_similarity_match",
    },
    {
      label: "reservation",
      overrides: { reservation: "conflict" },
      note: "reservation_conflict",
    },
  ] satisfies readonly {
    readonly label: string;
    readonly overrides: Partial<NoveltyPolicyInput>;
    readonly note: string;
  }[])("rejects a $label duplicate signal", ({ overrides, note }) => {
    const decision = evaluateNoveltyPolicy(baseInput(overrides));
    expect(decision.outcome).toBe("no_acceptable_candidate");
    expect(decision.evidence.notes).toContain(note);
  });

  it.each([
    {
      label: "quality",
      evaluation: {
        qualityScore: 0.6,
        qualityFloorPassed: false,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      note: "quality_floor_not_met",
    },
    {
      label: "brand safety",
      evaluation: {
        qualityScore: 0.8,
        qualityFloorPassed: true,
        brandSafetyPassed: false,
        brandSafetyFindings: ["unsafe"],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      note: "brand_safety_not_met",
    },
    {
      label: "claims",
      evaluation: {
        qualityScore: 0.8,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: false,
        claimsFindings: ["unsupported"],
      },
      note: "claims_compliance_not_met",
    },
  ])("lets the $label floor outrank difference", ({ evaluation, note }) => {
    const decision = evaluateNoveltyPolicy(
      baseInput({ quality: { status: "available", evaluation } }),
    );
    expect(decision.outcome).toBe("no_acceptable_candidate");
    expect(decision.evidence.notes).toContain(note);
  });

  it.each([
    "embedding_invalid",
    "embedding_space_incompatible",
    "exact_copy_cohort_unavailable",
    "judge_unavailable",
    "structured_comparison_unavailable",
  ] satisfies readonly NonNullable<NoveltyPolicyInput["failures"]>[number][])(
    "turns %s into failed_unknown",
    (failure) => {
      const decision = evaluateNoveltyPolicy(
        baseInput({ failures: [failure] }),
      );
      expect(decision.outcome).toBe("failed_unknown");
      expect(decision.evidence.notes).toContain(`failure:${failure}`);
    },
  );

  it("requires candidate-stage reservation while omitting output-only gates", () => {
    const decision = evaluateNoveltyPolicy(
      baseInput({
        stage: "candidate_direction",
        exactCopy: { status: "not_applicable" },
        quality: { status: "not_applicable" },
        reservation: "won",
      }),
    );
    expect(decision.outcome).toBe("novel");
  });

  it("records structured matches as bounded evidence without making them authority", () => {
    const decision = evaluateNoveltyPolicy(
      baseInput({ structuredFeatureMatches: ["hook", "angle"] }),
    );
    expect(decision.outcome).toBe("novel");
    expect(decision.evidence.notes).toContain(
      "structured_feature_matches:angle,hook",
    );
  });
});
