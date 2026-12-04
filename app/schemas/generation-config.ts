import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe the governed configuration records Phase 3
// generation resolves at run time (product brief §9, §11 step 6, §15.3, §20):
// products, audiences, funnels, brand and claim rules, prompt templates and
// their immutable versions, versioned model routes, and versioned generation
// policies. Rows are provisioned through MR-04's admin-scoped, audited
// application surface — never a seed script (docs/production-data.md).
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

/**
 * A version label for governed configuration: prompt versions, model-route
 * versions, policy versions, fingerprint schema versions, cohort component
 * versions. Same shape the Phase 2 representation versions use, so one
 * spelling (`v1`, `2026-08-31.1`, `claims-2`) works across every ledger.
 */
export const configVersionLabelSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/u, {
    error:
      "must be a lowercase version label such as v1 or 2026-08-31.1 (letters, digits, dot, underscore, hyphen)",
  })
  .max(100, { error: "must be at most 100 characters" })
  .brand<"ConfigVersionLabel">();

export type ConfigVersionLabel = z.infer<typeof configVersionLabelSchema>;

/** Keep authored governed names listable without accepting essays. */
export const GOVERNED_NAME_MAX_LENGTH = 200;

export const governedNameSchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty name" })
  .max(GOVERNED_NAME_MAX_LENGTH, {
    error: `must be at most ${GOVERNED_NAME_MAX_LENGTH} characters`,
  });

/** Bounded free text for governed descriptions and rule bodies. */
export const GOVERNED_TEXT_MAX_LENGTH = 5_000;

export const governedTextSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be blank" })
  .max(GOVERNED_TEXT_MAX_LENGTH, {
    error: `must be at most ${GOVERNED_TEXT_MAX_LENGTH} characters`,
  });

/**
 * Where a governed record stands. Editing is retire-and-replace: a generation
 * records the exact row it resolved, so rewriting a live row in place would
 * rewrite history that `generation_*` provenance still points at.
 */
export const governedRecordStatusSchema = z.enum(["active", "retired"]);

export type GovernedRecordStatus = z.infer<typeof governedRecordStatusSchema>;

export const GOVERNED_RECORD_STATUSES: readonly GovernedRecordStatus[] =
  governedRecordStatusSchema.options;

/** The one legal move: a record leaves service and never returns. */
export const GOVERNED_RECORD_TRANSITIONS: Readonly<
  Record<GovernedRecordStatus, readonly GovernedRecordStatus[]>
> = {
  active: ["retired"],
  retired: [],
};

export function canTransitionGovernedRecordStatus(
  from: GovernedRecordStatus,
  to: GovernedRecordStatus,
): boolean {
  return GOVERNED_RECORD_TRANSITIONS[from].includes(to);
}

export const productIdSchema = z.uuid().brand<"ProductId">();
export type ProductId = z.infer<typeof productIdSchema>;

export const audienceIdSchema = z.uuid().brand<"AudienceId">();
export type AudienceId = z.infer<typeof audienceIdSchema>;

export const funnelIdSchema = z.uuid().brand<"FunnelId">();
export type FunnelId = z.infer<typeof funnelIdSchema>;

export const brandRuleIdSchema = z.uuid().brand<"BrandRuleId">();
export type BrandRuleId = z.infer<typeof brandRuleIdSchema>;

export const claimRuleIdSchema = z.uuid().brand<"ClaimRuleId">();
export type ClaimRuleId = z.infer<typeof claimRuleIdSchema>;

export const promptTemplateIdSchema = z.uuid().brand<"PromptTemplateId">();
export type PromptTemplateId = z.infer<typeof promptTemplateIdSchema>;

export const promptVersionIdSchema = z.uuid().brand<"PromptVersionId">();
export type PromptVersionId = z.infer<typeof promptVersionIdSchema>;

export const modelRouteIdSchema = z.uuid().brand<"ModelRouteId">();
export type ModelRouteId = z.infer<typeof modelRouteIdSchema>;

export const modelRouteVersionIdSchema = z
  .uuid()
  .brand<"ModelRouteVersionId">();
export type ModelRouteVersionId = z.infer<typeof modelRouteVersionIdSchema>;

export const generationPolicyIdSchema = z.uuid().brand<"GenerationPolicyId">();
export type GenerationPolicyId = z.infer<typeof generationPolicyIdSchema>;

/**
 * Whether a claim rule demands or forbids language (product brief §6.3, §7):
 * "Required supporting claims" and "Prohibited claims or language" are the two
 * governed facts every deliverable's inputs carry.
 */
export const claimRuleKindSchema = z.enum(["required", "prohibited"]);

export type ClaimRuleKind = z.infer<typeof claimRuleKindSchema>;

export const CLAIM_RULE_KINDS: readonly ClaimRuleKind[] =
  claimRuleKindSchema.options;

/**
 * A model-route key names a task lane, not a model (product brief §15.3):
 * which model serves the lane is the versioned row underneath it. A format
 * rather than an enumeration so adding a lane is configuration, not a
 * migration — §27.1 leaves the routing policy unresolved on purpose.
 */
export const modelRouteKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/u, {
    error:
      "must be a lowercase route key such as text_default or image_generation",
  })
  .max(100, { error: "must be at most 100 characters" })
  .brand<"ModelRouteKey">();

export type ModelRouteKey = z.infer<typeof modelRouteKeySchema>;

/**
 * Where a governed version stands. Unlike a plain governed record, a version
 * is born inactive: `draft` exists so an admin can stage the next prompt or
 * model configuration before one explicit activation swap, and the partial
 * unique index in Postgres holds "at most one active version per owner".
 */
export const governedVersionStatusSchema = z.enum([
  "draft",
  "active",
  "retired",
]);

export type GovernedVersionStatus = z.infer<typeof governedVersionStatusSchema>;

export const GOVERNED_VERSION_STATUSES: readonly GovernedVersionStatus[] =
  governedVersionStatusSchema.options;

/**
 * The legal moves. Forward-only: a retired version never serves again —
 * reviving old behavior is a new version row, so provenance written against
 * the old one stays true.
 */
export const GOVERNED_VERSION_TRANSITIONS: Readonly<
  Record<GovernedVersionStatus, readonly GovernedVersionStatus[]>
> = {
  draft: ["active", "retired"],
  active: ["retired"],
  retired: [],
};

export function canTransitionGovernedVersionStatus(
  from: GovernedVersionStatus,
  to: GovernedVersionStatus,
): boolean {
  return GOVERNED_VERSION_TRANSITIONS[from].includes(to);
}

/**
 * The deployment-configured parameters one model-route version pins:
 * the provider model plus the sampling/output knobs the evaluation gate
 * measured together. Bounded and explicit — an unknown key is a typo, not a
 * capability (product brief §15.3, §27.1).
 */
export const modelRouteParametersSchema = z
  .object({
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    maxOutputTokens: z.int().positive().max(200_000).optional(),
    reasoningEffort: z.enum(["minimal", "low", "medium", "high"]).optional(),
    imageSize: z
      .string()
      .regex(/^\d{2,5}x\d{2,5}$/u, {
        error: "must be a WxH pixel size such as 1024x1024",
      })
      .optional(),
    imageQuality: z.enum(["low", "medium", "high"]).optional(),
  })
  .strict();

export type ModelRouteParameters = z.infer<typeof modelRouteParametersSchema>;

/**
 * The distance functions pgvector can execute exactly (decision D-9: exact
 * search, no approximate index without measured need). A capability ceiling:
 * the active policy chooses one per embedding space.
 */
export const embeddingDistanceFunctionSchema = z.enum([
  "cosine",
  "l2",
  "inner_product",
]);

export type EmbeddingDistanceFunction = z.infer<
  typeof embeddingDistanceFunctionSchema
>;

export const EMBEDDING_DISTANCE_FUNCTIONS: readonly EmbeddingDistanceFunction[] =
  embeddingDistanceFunctionSchema.options;

/**
 * pgvector stores at most 16,000 dimensions in a `vector` column; every
 * mainstream embedding model is far below it. The ceiling keeps a corrupted
 * configuration from writing an unusable row.
 */
export const EMBEDDING_DIMENSIONS_MAX = 16_000;

/**
 * One versioned embedding space: fingerprints are comparable only within an
 * identical space, and incompatible spaces must never be compared as though
 * they were equivalent (product brief §15.6). The four fields together are
 * the compatibility key each fingerprint row records.
 */
export const embeddingSpaceSchema = z
  .object({
    model: governedNameSchema,
    dimensions: z.int().positive().max(EMBEDDING_DIMENSIONS_MAX),
    distanceFunction: embeddingDistanceFunctionSchema,
    fingerprintSchemaVersion: configVersionLabelSchema,
  })
  .strict();

export type EmbeddingSpace = z.infer<typeof embeddingSpaceSchema>;

/**
 * The longest window a cooldown may claim: four years, the ceiling the
 * fingerprint window already uses, because a cooldown can never outlive the
 * fingerprint that enforces it (§13). Exports follow the output-retention
 * ceiling of two years for the same reason — a package never outlives the
 * class of material it was cut from.
 */
export const COOLDOWN_DAYS_MAX = 1_460;
export const EXPORT_RETENTION_DAYS_MAX = 730;

/**
 * Phase 4's creative-memory policy (product brief §12, §13, §15.6, §27.12):
 * how long an approved or rejected concept keeps informing later cycles, how
 * far outside the block band a match is still disclosed, and which prior
 * outcomes an authorized person may deliberately reuse.
 *
 * Every number is an operator's choice through the evaluation gate (plan
 * D-P4-6). A cooldown of zero days is a legitimate choice — "approved
 * concepts are not avoided" — and is distinct from the block being absent,
 * which means no creative-memory policy has been selected at all.
 *
 * `reuse` says which *concepts* may be reused, never which *people* may
 * authorize it: authorization scopes live only on the verified Clerk session
 * (invariant 6), and a policy row that named a scope would be a database row
 * deciding access.
 */
export const creativeMemoryPolicySchema = z
  .object({
    cooldowns: z
      .object({
        /** Days an approved concept is avoided or penalized after its decision (§13). */
        approvedConceptDays: z.int().min(0).max(COOLDOWN_DAYS_MAX),
        /** Days a rejected concept is avoided or penalized after its decision (§13). */
        rejectedConceptDays: z.int().min(0).max(COOLDOWN_DAYS_MAX),
      })
      .strict(),
    disclosure: z
      .object({
        /**
         * Matches farther than the block threshold but at or under this
         * distance proceed as `similar_with_disclosure`, with the nearest
         * historical match recorded (§15.6). Same embedding space, same
         * distance function, same 2 ceiling as the block threshold.
         */
        semanticDistanceThreshold: z.number().gt(0).max(2),
      })
      .strict(),
    reuse: z
      .object({
        /** Whether an approved concept inside its cooldown may be reused deliberately. */
        approvedConcepts: z.boolean(),
        /** Whether a rejected concept inside its cooldown may be reused deliberately. */
        rejectedConcepts: z.boolean(),
      })
      .strict(),
  })
  .strict();

/**
 * The complete versioned generation policy Phase 3 reads (product brief
 * §27.2, §27.9, §27.12; plan decision D-P3-5). Every number here is explicit,
 * versioned configuration selected through the evaluation gate — a policy row
 * carries the whole set so "which policy produced this decision" is one
 * identifier, never a scatter of literals hidden in workflow code.
 *
 * Implementations may ship documented non-production defaults, but activating
 * a policy for production is an operator decision (plan D-P3-5, owner: Emi
 * and the growth/brand reviewers).
 *
 * The Phase 4 additions — `retention.exportRetentionDays` and
 * `creativeMemory` — are optional as *blocks* and strict *inside*: a policy
 * written before Phase 4 stays valid, so an existing active row keeps
 * serving Phase 3 generation, while a block that is present must choose
 * every one of its numbers. Absence is not a default; it is "not configured",
 * and the feature that needs the block refuses rather than assuming one
 * (plan D-P4-6, RISK-P4-5).
 */
export const generationPolicyConfigSchema = z
  .object({
    /** Bounded candidate attempts per workflow before a terminal outcome (§11 step 9). */
    attemptBudget: z.int().min(1).max(10),
    novelty: z
      .object({
        embeddingSpace: embeddingSpaceSchema,
        /**
         * Candidates at or under this distance from an active-cycle
         * fingerprint are not novel. Interpreted within the policy's one
         * embedding space; 2 is the cosine-distance ceiling.
         */
        semanticDistanceThreshold: z.number().gt(0).max(2),
        /**
         * Structured comparison features (angle, hook, and their successors)
         * the decision records beside embedding distance — evidence, not a
         * second authority (§15.6).
         */
        comparisonFeatures: z.array(governedNameSchema).max(20),
        /** Optional judge lane for a structured comparison step (§27.12). */
        judgeModelRouteKey: modelRouteKeySchema.optional(),
      })
      .strict(),
    quality: z
      .object({
        /**
         * The floor a candidate must clear: quality wins over increasingly
         * weak output produced only to be different (§15.6).
         */
        minimumQualityScore: z.number().min(0).max(1),
      })
      .strict(),
    retention: z
      .object({
        /** Temporary-output lifetime until Phase 4's sweep consumes it (§27.2). */
        outputRetentionDays: z.int().min(1).max(730),
        /** Semantic-fingerprint retention window (§13). */
        fingerprintRetentionDays: z.int().min(1).max(1_460),
        /** Exact-copy-hash protection lifetime — independent of the above (§13). */
        exactCopyProtectionDays: z.int().min(1).max(1_460),
        /**
         * How long a final export package stays downloadable (§6.7, §27.2).
         * Absent until an operator selects it: without a window no export can
         * record the expiry it must be born with, so the export surface
         * refuses rather than inventing one (plan D-P4-6, RISK-P4-5).
         */
        exportRetentionDays: z
          .int()
          .min(1)
          .max(EXPORT_RETENTION_DAYS_MAX)
          .optional(),
      })
      .strict(),
    budgets: z
      .object({
        /** Per-user concurrency ceiling (§27.9, unresolved — configurable). */
        perUserConcurrentWorkflows: z.int().min(1).max(100),
        /** Per-user daily workflow ceiling (§27.9, unresolved — configurable). */
        perUserDailyWorkflows: z.int().min(1).max(1_000),
      })
      .strict(),
    quantity: z
      .object({
        /** Ceiling on TOF/BOF items per request until §27.9 resolves. */
        maximumItemsPerRequest: z.int().min(1).max(40),
      })
      .strict(),
    creativeMemory: creativeMemoryPolicySchema.optional(),
  })
  .strict()
  .superRefine((policy, context) => {
    const memory = policy.creativeMemory;
    if (memory === undefined) return;

    // §13: an avoidance cooldown cannot outlive the semantic fingerprint that
    // enforces it. The row-level CHECK on `generation_concept_cooldowns`
    // holds the same rule per cooldown; this is the policy-level half, so a
    // document that could never be honored is refused before activation.
    const fingerprintDays = policy.retention.fingerprintRetentionDays;
    for (const outcome of [
      "approvedConceptDays",
      "rejectedConceptDays",
    ] as const) {
      if (memory.cooldowns[outcome] > fingerprintDays) {
        context.addIssue({
          code: "custom",
          path: ["creativeMemory", "cooldowns", outcome],
          message: `must not exceed retention.fingerprintRetentionDays (${fingerprintDays}): a cooldown cannot outlive the fingerprint that enforces it`,
        });
      }
    }

    // The disclosure band sits outside the block band, or it is not a band.
    if (
      memory.disclosure.semanticDistanceThreshold <
      policy.novelty.semanticDistanceThreshold
    ) {
      context.addIssue({
        code: "custom",
        path: ["creativeMemory", "disclosure", "semanticDistanceThreshold"],
        message: `must be at least novelty.semanticDistanceThreshold (${policy.novelty.semanticDistanceThreshold}): a match closer than the block threshold is blocked, not disclosed`,
      });
    }
  });

export type GenerationPolicyConfig = z.infer<
  typeof generationPolicyConfigSchema
>;

export type CreativeMemoryPolicy = z.infer<typeof creativeMemoryPolicySchema>;
