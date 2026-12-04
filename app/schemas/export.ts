import { z } from "zod";

import { configVersionLabelSchema } from "./generation-config";
import { generationOutputIdSchema } from "./generation";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe §20's `exports`: one final package cut
// from one approved output version, written once to a server-generated
// pathname under the private store's `exports/` prefix (product brief §6.7,
// §14), and read only through exact-path short-lived grants (invariant 7).
// The row is the write intent: it exists, with its pathname and expiry,
// before any byte is written (§17), so a package that never finished is
// still a discoverable fact for reconciliation.
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

export const exportIdSchema = z.uuid().brand<"ExportId">();
export type ExportId = z.infer<typeof exportIdSchema>;

/**
 * Where an export stands. `pending` is the persisted intent before bytes;
 * `ready` names the checksum, size, and time the package was verified at;
 * `failed` names a safe reason. Expiry is not a state — it is `expires_at`
 * against the clock, and deletion is `deleted_at`, because a swept package
 * must still be readable as "there was an export here" for its audit trail.
 */
export const exportStatusSchema = z.enum(["pending", "ready", "failed"]);

export type ExportStatus = z.infer<typeof exportStatusSchema>;

export const EXPORT_STATUSES: readonly ExportStatus[] =
  exportStatusSchema.options;

export const TERMINAL_EXPORT_STATUSES: readonly ExportStatus[] = [
  "ready",
  "failed",
];

/** The legal moves, forward-only: a package is built once or not at all. */
export const EXPORT_TRANSITIONS: Readonly<
  Record<ExportStatus, readonly ExportStatus[]>
> = {
  pending: ["ready", "failed"],
  ready: [],
  failed: [],
};

export function canTransitionExportStatus(
  from: ExportStatus,
  to: ExportStatus,
): boolean {
  return EXPORT_TRANSITIONS[from].includes(to);
}

/**
 * An export format is a lowercase key naming a packaging lane
 * (`creative_package_zip`, `advertorial_pdf`), not a file extension or a
 * media type. A format rather than an enumeration, for the same reason model
 * routes are: §27.7 leaves the final format set unresolved, so adding a
 * format is versioned configuration, not a migration. The exact layout a key
 * produces is pinned by its `formatVersion` label.
 */
export const exportFormatKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/u, {
    error: "must be a lowercase format key such as creative_package_zip",
  })
  .max(50, { error: "must be at most 50 characters" })
  .brand<"ExportFormatKey">();

export type ExportFormatKey = z.infer<typeof exportFormatKeySchema>;

/** The versioned layout one format key produced; the same spelling every governed version uses. */
export const exportFormatVersionSchema = configVersionLabelSchema;

const UUID_PATTERN =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * A server-generated private pathname for one export package, pinned to
 * §14's `exports/{exportId}/` prefix: the export's own identity, then one
 * object named `package` with a short lowercase extension. The database
 * CHECK re-derives this shape from the row's own id, so a package cannot
 * point into another export's prefix, into `generated/`, or anywhere the
 * grant allowlist does not expect.
 */
export const exportPathnameSchema = z
  .string()
  .regex(
    new RegExp(`^exports/${UUID_PATTERN}/package\\.[a-z0-9]{1,10}$`, "u"),
    {
      error: "must be exports/{exportId}/package.{extension}",
    },
  )
  .brand<"ExportPathname">();

export type ExportPathname = z.infer<typeof exportPathnameSchema>;

/**
 * The media type the package is served as. A shape rather than an allowlist,
 * because the format set is configuration (§27.7); the format lane that
 * writes the package owns the exact pairing of key, extension, and type.
 */
export const exportContentTypeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u, {
    error: "must be a lowercase media type such as application/zip",
  })
  .max(255, { error: "must be at most 255 characters" })
  .brand<"ExportContentType">();

export type ExportContentType = z.infer<typeof exportContentTypeSchema>;

/**
 * The complete browser-supplied export request. Approval state, ownership,
 * and the format's versioned layout are never part of it: the server
 * re-reads the output and its decided approval from current database truth
 * and resolves the format against configuration (invariant 6).
 */
export const exportRequestSubmissionSchema = z
  .object({
    outputId: generationOutputIdSchema,
    format: exportFormatKeySchema,
  })
  .strict();

export type ExportRequestSubmission = z.infer<
  typeof exportRequestSubmissionSchema
>;

/**
 * The audit vocabulary for exports and downloads (§6.7 "exports carry their
 * own audit trail"), in the existing dotted namespace style. Every download
 * is its own record: a grant issued is a fact about who read what, when.
 */
export const EXPORT_AUDIT_ACTIONS = {
  requested: "generation.export.requested",
  completed: "generation.export.completed",
  failed: "generation.export.failed",
  downloaded: "generation.export.downloaded",
  expired: "generation.export.expired",
} as const;

/**
 * What an export audit record may carry: identifiers, the format and its
 * version, and safe measurements. Never the pathname or a grant URL — the
 * row holds the pathname, and a grant is short-lived by design (invariant 7).
 */
export const exportAuditMetadataSchema = z
  .object({
    exportId: z.uuid(),
    outputId: z.uuid(),
    workflowId: z.uuid(),
    format: exportFormatKeySchema,
    formatVersion: exportFormatVersionSchema,
    sizeInBytes: z.int().positive().optional(),
    errorCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/u)
      .optional(),
    expiresAt: z.iso.datetime().optional(),
  })
  .strict();

export type ExportAuditMetadata = z.infer<typeof exportAuditMetadataSchema>;
