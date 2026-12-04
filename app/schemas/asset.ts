import { z } from "zod";

import { outboxEventTypeSchema, type OutboxEventType } from "./outbox";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe an asset — an uploaded reference file on its
// way through `uploading → quarantined → processing → ready / rejected`
// (invariant 3) and, if a human approves it, into the governed Library
// (invariant 2).
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so
// `app/lib/db/schema.test.ts` asserts the two never drift, and
// `app/lib/db/schema.db.test.ts` proves the constraints bite against a real
// Postgres.

/**
 * Why the file was uploaded — the "intended asset purpose" §10.1 requires the
 * prepare step to validate before any byte moves.
 *
 * - `library_reference` — a Library candidate on the §10 path toward review.
 * - `workflow_input` — a temporary reference for one generation workflow
 *   (product brief §11 step 2). It crosses the same untrusted processing
 *   boundary as every upload, but it is never a Library candidate and never
 *   File Search material: Postgres holds its `reference_status` to `none`
 *   (`assets_workflow_input_reference_check`), which the approval-grants-
 *   permanence constraints extend into "never permanent" — so exclusion from
 *   the Library is an invariant, not a review-queue filter.
 */
export const assetPurposeSchema = z.enum([
  "library_reference",
  "workflow_input",
]);

export type AssetPurpose = z.infer<typeof assetPurposeSchema>;

export const ASSET_PURPOSES: readonly AssetPurpose[] =
  assetPurposeSchema.options;

/**
 * Where the bytes are in the ingestion pipeline (product brief §10, §13).
 *
 * - `uploading` — an intent exists; the browser may still be sending bytes.
 * - `quarantined` — the upload completed into the private quarantine prefix.
 *   Untrusted: nothing may consume it (invariant 3).
 * - `processing` — a deny-all sandbox is validating and re-encoding it.
 * - `ready` — processing succeeded; safe derivatives exist and the checksum
 *   of record is written. Terminal for this dimension.
 * - `rejected` — the pipeline refused it, with a recorded reason. Terminal
 *   (invariant 3), and reachable from every non-terminal state: an abandoned
 *   upload, an unprocessable quarantined object, and a failed processing run
 *   all end here rather than lingering as if work were still coming.
 */
export const assetProcessingStatusSchema = z.enum([
  "uploading",
  "quarantined",
  "processing",
  "ready",
  "rejected",
]);

export type AssetProcessingStatus = z.infer<typeof assetProcessingStatusSchema>;

export const ASSET_PROCESSING_STATUSES: readonly AssetProcessingStatus[] =
  assetProcessingStatusSchema.options;

/** The two states the pipeline never moves an asset out of. */
export const TERMINAL_ASSET_PROCESSING_STATUSES: readonly AssetProcessingStatus[] =
  ["ready", "rejected"];

/**
 * The legal moves. Forward-only — `ready` is reachable only through
 * `processing`, so no asset can look consumable without having been
 * processed — and `rejected` is reachable from every non-terminal state.
 *
 * Postgres cannot compare a row's previous value in a CHECK without a
 * trigger, and triggers need hand-written migrations this repository does not
 * allow (rules/db.md). So this map is the transition authority: state-changing
 * writes guard on the expected current status, and the unit suite holds the
 * map itself to the shape described above.
 */
export const ASSET_PROCESSING_TRANSITIONS: Readonly<
  Record<AssetProcessingStatus, readonly AssetProcessingStatus[]>
> = {
  uploading: ["quarantined", "rejected"],
  quarantined: ["processing", "rejected"],
  processing: ["ready", "rejected"],
  ready: [],
  rejected: [],
};

export function canTransitionAssetProcessingStatus(
  from: AssetProcessingStatus,
  to: AssetProcessingStatus,
): boolean {
  return ASSET_PROCESSING_TRANSITIONS[from].includes(to);
}

/**
 * Where the asset stands with the Library (product brief §13).
 *
 * - `none` — not offered for review. Every asset starts here, and stays here
 *   unless processing succeeds: only a `ready` asset may hold any other value.
 * - `candidate` — ready and awaiting a human decision.
 * - `approved` — an authorized human explicitly admitted it (invariant 2).
 * - `rejected` — a human declined the candidate. Terminal.
 * - `superseded` — a newer approved reference replaced it. Terminal, and the
 *   trigger for de-indexing (invariant 4).
 */
export const assetReferenceStatusSchema = z.enum([
  "none",
  "candidate",
  "approved",
  "rejected",
  "superseded",
]);

export type AssetReferenceStatus = z.infer<typeof assetReferenceStatusSchema>;

export const ASSET_REFERENCE_STATUSES: readonly AssetReferenceStatus[] =
  assetReferenceStatusSchema.options;

/** The two states no review or supersession will move an asset out of. */
export const TERMINAL_ASSET_REFERENCE_STATUSES: readonly AssetReferenceStatus[] =
  ["rejected", "superseded"];

/**
 * The legal moves. Approval is never implicit and never skips candidacy
 * (invariant 2), and nothing returns: a declined candidate stays declined,
 * and a superseded reference is history rather than a queue entry. Removal of
 * an approved reference is not a transition — it is `deleted_at`, which
 * leaves the approval facts intact for reconciliation and audit.
 */
export const ASSET_REFERENCE_TRANSITIONS: Readonly<
  Record<AssetReferenceStatus, readonly AssetReferenceStatus[]>
> = {
  none: ["candidate"],
  candidate: ["approved", "rejected"],
  approved: ["superseded"],
  rejected: [],
  superseded: [],
};

export function canTransitionAssetReferenceStatus(
  from: AssetReferenceStatus,
  to: AssetReferenceStatus,
): boolean {
  return ASSET_REFERENCE_TRANSITIONS[from].includes(to);
}

/**
 * The two decisions a Library reviewer can make about a ready candidate.
 *
 * This is shared because the browser submits it and the server action parses
 * it again. The words are commands rather than persisted states: `reject`
 * moves a candidate to the `rejected` reference status, while `approve` moves
 * it to `approved` and grants permanence in the same transaction.
 */
export const assetReviewDecisionSchema = z.enum(["approve", "reject"]);

export type AssetReviewDecision = z.infer<typeof assetReviewDecisionSchema>;

/** The complete, browser-supplied review form — authority is never part of it. */
export const assetReviewSubmissionSchema = z.object({
  assetId: z.uuid(),
  decision: assetReviewDecisionSchema,
});

export type AssetReviewSubmission = z.infer<typeof assetReviewSubmissionSchema>;

/** Keep an authored governance reason useful in audit without accepting essays. */
export const ASSET_GOVERNANCE_REASON_MAX_LENGTH = 500;

export const assetGovernanceReasonSchema = z
  .string()
  .trim()
  .min(1, { error: "must explain why the reference is changing" })
  .max(ASSET_GOVERNANCE_REASON_MAX_LENGTH, {
    error: `must be at most ${ASSET_GOVERNANCE_REASON_MAX_LENGTH} characters`,
  });

const removeApprovedReferenceSubmissionSchema = z.object({
  action: z.literal("remove-reference"),
  assetId: z.uuid(),
  reason: assetGovernanceReasonSchema,
});

const supersedeApprovedReferenceSubmissionSchema = z
  .object({
    action: z.literal("supersede-reference"),
    assetId: z.uuid(),
    replacementAssetId: z.uuid(),
    reason: assetGovernanceReasonSchema,
  })
  .refine((value) => value.assetId !== value.replacementAssetId, {
    error: "must choose a different approved replacement",
    path: ["replacementAssetId"],
  });

/**
 * The complete browser-supplied removal/supersession command. Authority and
 * actor identity come only from the verified server session (invariant 6).
 */
export const assetGovernanceSubmissionSchema = z.discriminatedUnion("action", [
  removeApprovedReferenceSubmissionSchema,
  supersedeApprovedReferenceSubmissionSchema,
]);

export type AssetGovernanceSubmission = z.infer<
  typeof assetGovernanceSubmissionSchema
>;

/**
 * How long the asset is meant to live (product brief §13, invariant 1).
 * `temporary` is the default everything is born with; `permanent` is granted
 * by the explicit approval that admits an asset into the Library, never by
 * iteration, download, or export (invariant 2).
 */
export const assetRetentionClassSchema = z.enum(["temporary", "permanent"]);

export type AssetRetentionClass = z.infer<typeof assetRetentionClassSchema>;

export const ASSET_RETENTION_CLASSES: readonly AssetRetentionClass[] =
  assetRetentionClassSchema.options;

/**
 * The renditions processing writes for the UI: a full `preview` and a list
 * `thumbnail`. Both are re-encoded inside the sandbox — an original is never
 * one of these, whatever its format (invariant 8).
 */
export const assetDerivativeKindSchema = z.enum(["preview", "thumbnail"]);

export type AssetDerivativeKind = z.infer<typeof assetDerivativeKindSchema>;

export const ASSET_DERIVATIVE_KINDS: readonly AssetDerivativeKind[] =
  assetDerivativeKindSchema.options;

/**
 * What a derivative may be encoded as: exactly the safe raster formats §14
 * lets the UI render. Deliberately narrower than the upload allowlist —
 * SVG, TIFF, AVIF, and GIF may come in, but only these three come out, which
 * is what makes serving a derivative safe by construction (invariant 8).
 */
export const assetDerivativeContentTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export type AssetDerivativeContentType = z.infer<
  typeof assetDerivativeContentTypeSchema
>;

export const ASSET_DERIVATIVE_CONTENT_TYPES: readonly AssetDerivativeContentType[] =
  assetDerivativeContentTypeSchema.options;

/**
 * The checksum of record: an app-computed SHA-256 in lowercase hex, computed
 * inside the processing sandbox. Never a Blob or multipart ETag — measured
 * 2026-08-20, a multipart ETag is a composite `<md5>-N`, not a content hash
 * (product brief §14, decision D-8).
 */
export const sha256ChecksumSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/u, {
    error: "must be a SHA-256 digest as 64 lowercase hex characters",
  })
  .brand<"Sha256Checksum">();

export type Sha256Checksum = z.infer<typeof sha256ChecksumSchema>;

/**
 * The outbox event a completed upload commits alongside the `uploading →
 * quarantined` transition (invariant 9): the instruction that starts §10.6's
 * sandbox processing. Emitted by the storage completion path (MR-02); consumed
 * by the processing workflow (MR-03). A deployment claims this type only when
 * that consumer is registered; an older or incompatible revision leaves it
 * pending without spending an attempt.
 */
export const ASSET_PROCESSING_REQUESTED_EVENT_TYPE: OutboxEventType =
  outboxEventTypeSchema.parse("asset.processing.requested");

/**
 * Durable desired-absent intent for an approved reference that was removed or
 * superseded. MR-06D consumes it; deployments without that consumer leave it
 * pending under the event-type-filtered outbox claim boundary.
 */
export const ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE: OutboxEventType =
  outboxEventTypeSchema.parse("asset.retrieval_projection.absence_requested");

export const assetProjectionAbsenceRequestedPayloadSchema = z.object({
  assetId: z.uuid(),
});

export type AssetProjectionAbsenceRequestedPayload = z.infer<
  typeof assetProjectionAbsenceRequestedPayloadSchema
>;

/**
 * What the event carries: a reference, never the thing itself. The asset row
 * owns every fact processing needs; copying any of them here would hand a
 * retry a stale snapshot (see `app/schemas/outbox.ts` on payload size).
 */
export const assetProcessingRequestedPayloadSchema = z.object({
  assetId: z.uuid(),
});

export type AssetProcessingRequestedPayload = z.infer<
  typeof assetProcessingRequestedPayloadSchema
>;

/**
 * How long a stored original filename may be. Generous — every mainstream
 * filesystem stops at 255 bytes — while keeping a pathological value out of
 * an indexless text column nobody should have to page through.
 */
export const ASSET_ORIGINAL_FILENAME_MAX_LENGTH = 255;

/**
 * What the uploader called the file. Display material only: pathnames are
 * server-generated (invariant 7), so this never touches storage layout — it
 * exists for the Library UI and for the non-visual treatment documents get
 * (D-8: icon, filename, metadata).
 */
export const assetOriginalFilenameSchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty filename" })
  .max(ASSET_ORIGINAL_FILENAME_MAX_LENGTH, {
    error: `must be at most ${ASSET_ORIGINAL_FILENAME_MAX_LENGTH} characters`,
  });
