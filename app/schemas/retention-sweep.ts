import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe what the retention sweeps and storage
// reconciliation record when they act (product brief §13 `expired ->
// deleted`, §16, §17): the minimum non-sensitive audit fact that bytes, a
// fingerprint, a hash, or a cohort's coverage ended, and that the store and
// the database were compared. Phase 4's MR-07 writes these; the vocabulary
// is settled here so the schema, the sweep, and the Workflow Center agree on
// one spelling before any of them exist.

/**
 * The two private prefixes reconciliation compares against database truth
 * (§14, §17). Quarantine and previews belong to the Phase 2 asset lifecycle
 * and are reconciled there.
 */
export const reconciledStoragePrefixSchema = z.enum(["generated", "exports"]);

export type ReconciledStoragePrefix = z.infer<
  typeof reconciledStoragePrefixSchema
>;

export const RECONCILED_STORAGE_PREFIXES: readonly ReconciledStoragePrefix[] =
  reconciledStoragePrefixSchema.options;

/**
 * The audit vocabulary for expiry and reconciliation, in the existing dotted
 * namespace style. Each expiry action is the record that a specific coverage
 * or availability ended — the application must never claim it after (§13).
 */
export const RETENTION_AUDIT_ACTIONS = {
  outputExpired: "generation.output.expired",
  fingerprintExpired: "generation.fingerprint.expired",
  exactCopyHashExpired: "generation.exact_copy_hash.expired",
  exactCopyCohortRetired: "generation.exact_copy_cohort.retired",
  writeIntentReconciled: "generation.output_file.reconciled",
  inventoryReconciled: "storage.inventory.reconciled",
} as const;

/**
 * What a retention or reconciliation audit record may carry: identifiers of
 * the rows acted on and counts of what was compared, deleted, or repaired.
 * Never a pathname, a URL, or content — the rows hold the exact pathnames
 * the sweep owned, and the history says which rows.
 */
export const retentionAuditMetadataSchema = z
  .object({
    outputId: z.uuid().optional(),
    workflowId: z.uuid().optional(),
    fingerprintId: z.uuid().optional(),
    exactCopyHashId: z.uuid().optional(),
    cohortId: z.uuid().optional(),
    exportId: z.uuid().optional(),
    writeIntentId: z.uuid().optional(),
    claimId: z.uuid().optional(),
    prefix: reconciledStoragePrefixSchema.optional(),
    fileCount: z.int().nonnegative().optional(),
    deletedCount: z.int().nonnegative().optional(),
    missingCount: z.int().nonnegative().optional(),
    orphanCount: z.int().nonnegative().optional(),
    repairedCount: z.int().nonnegative().optional(),
    cooldownsEnded: z.int().nonnegative().optional(),
  })
  .strict();

export type RetentionAuditMetadata = z.infer<
  typeof retentionAuditMetadataSchema
>;
