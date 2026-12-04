import { describe, expect, it } from "vitest";

import {
  canTransitionGovernedRecordStatus,
  canTransitionGovernedVersionStatus,
  CLAIM_RULE_KINDS,
  configVersionLabelSchema,
  COOLDOWN_DAYS_MAX,
  creativeMemoryPolicySchema,
  EMBEDDING_DIMENSIONS_MAX,
  EMBEDDING_DISTANCE_FUNCTIONS,
  embeddingSpaceSchema,
  EXPORT_RETENTION_DAYS_MAX,
  generationPolicyConfigSchema,
  GOVERNED_RECORD_STATUSES,
  GOVERNED_VERSION_STATUSES,
  modelRouteKeySchema,
  modelRouteParametersSchema,
} from "./generation-config";

describe("governed record lifecycle", () => {
  it("is the two states an admin can put a record in", () => {
    expect([...GOVERNED_RECORD_STATUSES]).toEqual(["active", "retired"]);
  });

  it("lets a record retire and never return", () => {
    expect(canTransitionGovernedRecordStatus("active", "retired")).toBe(true);
    expect(canTransitionGovernedRecordStatus("retired", "active")).toBe(false);
    expect(canTransitionGovernedRecordStatus("retired", "retired")).toBe(false);
  });
});

describe("governed version lifecycle", () => {
  it("is the three states a staged configuration moves through", () => {
    expect([...GOVERNED_VERSION_STATUSES]).toEqual([
      "draft",
      "active",
      "retired",
    ]);
  });

  it("moves forward only, so provenance keeps meaning what ran", () => {
    expect(canTransitionGovernedVersionStatus("draft", "active")).toBe(true);
    expect(canTransitionGovernedVersionStatus("draft", "retired")).toBe(true);
    expect(canTransitionGovernedVersionStatus("active", "retired")).toBe(true);
    expect(canTransitionGovernedVersionStatus("active", "draft")).toBe(false);
    expect(canTransitionGovernedVersionStatus("retired", "active")).toBe(false);
    expect(canTransitionGovernedVersionStatus("retired", "draft")).toBe(false);
  });
});

describe("configuration version labels", () => {
  it("accepts the spellings the Phase 2 representation ledger established", () => {
    expect(configVersionLabelSchema.parse("v1")).toBe("v1");
    expect(configVersionLabelSchema.parse("2026-08-31.1")).toBe("2026-08-31.1");
    expect(configVersionLabelSchema.parse("claims_2")).toBe("claims_2");
  });

  it("rejects uppercase, blank, and decorated labels", () => {
    expect(configVersionLabelSchema.safeParse("V1").success).toBe(false);
    expect(configVersionLabelSchema.safeParse("").success).toBe(false);
    expect(configVersionLabelSchema.safeParse("-v1").success).toBe(false);
    expect(configVersionLabelSchema.safeParse("v 1").success).toBe(false);
  });
});

describe("claim rule kinds", () => {
  it("is the required/prohibited pair every deliverable's inputs carry", () => {
    expect([...CLAIM_RULE_KINDS]).toEqual(["required", "prohibited"]);
  });
});

describe("model route keys", () => {
  it("accepts lowercase lane names", () => {
    expect(modelRouteKeySchema.parse("text_default")).toBe("text_default");
    expect(modelRouteKeySchema.parse("image_generation")).toBe(
      "image_generation",
    );
  });

  it("rejects a model name posing as a lane", () => {
    expect(modelRouteKeySchema.safeParse("gpt-5").success).toBe(false);
    expect(modelRouteKeySchema.safeParse("Text_Default").success).toBe(false);
    expect(modelRouteKeySchema.safeParse("").success).toBe(false);
  });
});

describe("model route parameters", () => {
  it("accepts the measured sampling and image knobs", () => {
    expect(
      modelRouteParametersSchema.parse({
        temperature: 0.7,
        maxOutputTokens: 4_096,
        imageSize: "1024x1024",
      }),
    ).toEqual({
      temperature: 0.7,
      maxOutputTokens: 4_096,
      imageSize: "1024x1024",
    });
  });

  it("rejects an unknown knob rather than silently carrying it", () => {
    expect(modelRouteParametersSchema.safeParse({ topK: 40 }).success).toBe(
      false,
    );
  });
});

describe("embedding spaces", () => {
  const space = {
    model: "text-embedding-x",
    dimensions: 1536,
    distanceFunction: "cosine",
    fingerprintSchemaVersion: "v1",
  };

  it("names the three distance functions pgvector executes exactly", () => {
    expect([...EMBEDDING_DISTANCE_FUNCTIONS]).toEqual([
      "cosine",
      "l2",
      "inner_product",
    ]);
  });

  it("accepts a complete versioned space", () => {
    expect(embeddingSpaceSchema.parse(space)).toEqual(space);
  });

  it("rejects dimensions pgvector cannot store", () => {
    expect(
      embeddingSpaceSchema.safeParse({ ...space, dimensions: 0 }).success,
    ).toBe(false);
    expect(
      embeddingSpaceSchema.safeParse({
        ...space,
        dimensions: EMBEDDING_DIMENSIONS_MAX + 1,
      }).success,
    ).toBe(false);
  });
});

describe("generation policy configuration", () => {
  const config = {
    attemptBudget: 3,
    novelty: {
      embeddingSpace: {
        model: "text-embedding-x",
        dimensions: 1536,
        distanceFunction: "cosine",
        fingerprintSchemaVersion: "v1",
      },
      semanticDistanceThreshold: 0.15,
      comparisonFeatures: ["angle", "hook"],
    },
    quality: { minimumQualityScore: 0.6 },
    retention: {
      outputRetentionDays: 30,
      fingerprintRetentionDays: 180,
      exactCopyProtectionDays: 365,
    },
    budgets: { perUserConcurrentWorkflows: 3, perUserDailyWorkflows: 40 },
    quantity: { maximumItemsPerRequest: 10 },
  };

  it("accepts one complete versioned policy document", () => {
    expect(generationPolicyConfigSchema.parse(config)).toEqual(config);
  });

  it("rejects a policy that omits a number instead of choosing one", () => {
    const { quality, ...withoutQuality } = config;
    void quality;
    expect(generationPolicyConfigSchema.safeParse(withoutQuality).success).toBe(
      false,
    );
  });

  it("rejects an unknown policy area rather than silently carrying it", () => {
    expect(
      generationPolicyConfigSchema.safeParse({ ...config, cooldowns: {} })
        .success,
    ).toBe(false);
  });

  it("rejects an unbounded attempt budget", () => {
    expect(
      generationPolicyConfigSchema.safeParse({ ...config, attemptBudget: 0 })
        .success,
    ).toBe(false);
    expect(
      generationPolicyConfigSchema.safeParse({ ...config, attemptBudget: 11 })
        .success,
    ).toBe(false);
  });

  describe("Phase 4 creative memory and export windows", () => {
    const creativeMemory = {
      cooldowns: { approvedConceptDays: 90, rejectedConceptDays: 180 },
      disclosure: { semanticDistanceThreshold: 0.3 },
      reuse: { approvedConcepts: true, rejectedConcepts: false },
    };
    const phase4 = {
      ...config,
      retention: { ...config.retention, exportRetentionDays: 14 },
      creativeMemory,
    };

    it("accepts a complete Phase 4 policy document", () => {
      expect(generationPolicyConfigSchema.parse(phase4)).toEqual(phase4);
    });

    it("keeps a Phase 3 policy valid, so an active row survives the deploy", () => {
      // Absence means "not configured": the feature that needs the block
      // refuses rather than assuming a number (plan D-P4-6, RISK-P4-5).
      const parsed = generationPolicyConfigSchema.parse(config);

      expect(parsed.creativeMemory).toBeUndefined();
      expect(parsed.retention.exportRetentionDays).toBeUndefined();
    });

    it("rejects a cooldown longer than the fingerprint that would enforce it", () => {
      // §13: a cooldown cannot outlive its fingerprint, so a policy that
      // promises one is refused at validation, not discovered at sweep time.
      const result = generationPolicyConfigSchema.safeParse({
        ...phase4,
        creativeMemory: {
          ...creativeMemory,
          cooldowns: {
            approvedConceptDays: 10,
            rejectedConceptDays: config.retention.fingerprintRetentionDays + 1,
          },
        },
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error.issues[0]?.path).toEqual([
        "creativeMemory",
        "cooldowns",
        "rejectedConceptDays",
      ]);
    });

    it("accepts a cooldown equal to fingerprint retention, and a zero-day one", () => {
      expect(
        generationPolicyConfigSchema.safeParse({
          ...phase4,
          creativeMemory: {
            ...creativeMemory,
            cooldowns: {
              approvedConceptDays: 0,
              rejectedConceptDays: config.retention.fingerprintRetentionDays,
            },
          },
        }).success,
      ).toBe(true);
    });

    it("rejects a disclosure band narrower than the block threshold", () => {
      const result = generationPolicyConfigSchema.safeParse({
        ...phase4,
        creativeMemory: {
          ...creativeMemory,
          disclosure: {
            semanticDistanceThreshold:
              config.novelty.semanticDistanceThreshold - 0.01,
          },
        },
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error.issues[0]?.path).toEqual([
        "creativeMemory",
        "disclosure",
        "semanticDistanceThreshold",
      ]);
    });

    it("rejects a present block that omits a number instead of choosing one", () => {
      const { reuse, ...withoutReuse } = creativeMemory;
      void reuse;

      expect(
        generationPolicyConfigSchema.safeParse({
          ...phase4,
          creativeMemory: withoutReuse,
        }).success,
      ).toBe(false);
    });

    it("rejects an unknown key inside the block, keeping the document strict", () => {
      expect(
        creativeMemoryPolicySchema.safeParse({
          ...creativeMemory,
          scopes: ["reviewer"],
        }).success,
      ).toBe(false);
      expect(
        creativeMemoryPolicySchema.safeParse({
          ...creativeMemory,
          reuse: { ...creativeMemory.reuse, authorizedScopes: ["admin"] },
        }).success,
      ).toBe(false);
    });

    it("bounds the windows to their documented ceilings", () => {
      expect(
        creativeMemoryPolicySchema.safeParse({
          ...creativeMemory,
          cooldowns: {
            approvedConceptDays: COOLDOWN_DAYS_MAX + 1,
            rejectedConceptDays: 0,
          },
        }).success,
      ).toBe(false);
      expect(
        generationPolicyConfigSchema.safeParse({
          ...config,
          retention: { ...config.retention, exportRetentionDays: 0 },
        }).success,
      ).toBe(false);
      expect(
        generationPolicyConfigSchema.safeParse({
          ...config,
          retention: {
            ...config.retention,
            exportRetentionDays: EXPORT_RETENTION_DAYS_MAX + 1,
          },
        }).success,
      ).toBe(false);
    });
  });
});
