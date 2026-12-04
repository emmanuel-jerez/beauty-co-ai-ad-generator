import { describe, expect, it } from "vitest";

import { generationConfigurationCommandSchema } from "./generation-configuration";

describe("generation configuration commands", () => {
  it("normalizes an omitted optional description to null", () => {
    expect(
      generationConfigurationCommandSchema.parse({
        kind: "create_product",
        name: "Beauty Co. Neck Cream",
        description: "",
      }),
    ).toEqual({
      kind: "create_product",
      name: "Beauty Co. Neck Cream",
      description: null,
    });
  });

  it("validates the governed generation policy at the admin boundary", () => {
    expect(
      generationConfigurationCommandSchema.safeParse({
        kind: "create_generation_policy",
        versionLabel: "v1",
        config: {
          attemptBudget: 3,
          novelty: {
            embeddingSpace: {
              model: "configured-embedding-model",
              dimensions: 1536,
              distanceFunction: "cosine",
              fingerprintSchemaVersion: "v1",
            },
            semanticDistanceThreshold: 0.15,
            comparisonFeatures: ["angle", "hook"],
          },
          quality: { minimumQualityScore: 0.75 },
          retention: {
            outputRetentionDays: 30,
            fingerprintRetentionDays: 90,
            exactCopyProtectionDays: 365,
          },
          budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 25 },
          quantity: { maximumItemsPerRequest: 10 },
        },
      }).success,
    ).toBe(true);
  });

  it("rejects unknown commands and unknown provider parameters", () => {
    expect(
      generationConfigurationCommandSchema.safeParse({
        kind: "delete_everything",
      }).success,
    ).toBe(false);
    expect(
      generationConfigurationCommandSchema.safeParse({
        kind: "create_model_route_version",
        modelRouteId: "11111111-1111-4111-8111-111111111111",
        versionLabel: "v1",
        model: "configured-model",
        parameters: { arbitraryVendorOption: true },
      }).success,
    ).toBe(false);
  });
});
