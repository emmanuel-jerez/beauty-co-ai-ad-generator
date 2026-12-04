import { z } from "zod";

import {
  generationOutputIdSchema,
  generationWorkflowIdSchema,
} from "./generation";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe Phase 4's historical creative memory
// (product brief §12, §13, §15.6, §20): the cooldown a human outcome places
// on a concept, enforced by exactly one retained semantic fingerprint, and
// the explicit, single-use authorization that lets an intentional revisit
// through. The Phase 4 plan settled where the outcome and cooldown live (lead
// L-3): not on the immutable fingerprint row, and not as mutable columns on
// the approval that decided it, but as their own row that names both — so a
// cooldown's end is a fact Postgres can hold against the fingerprint's expiry.
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

export const conceptCooldownIdSchema = z.uuid().brand<"ConceptCooldownId">();
export type ConceptCooldownId = z.infer<typeof conceptCooldownIdSchema>;

export const reuseAuthorizationIdSchema = z
  .uuid()
  .brand<"ReuseAuthorizationId">();
export type ReuseAuthorizationId = z.infer<typeof reuseAuthorizationIdSchema>;

/**
 * The human outcome a cooldown enforces: the two decided approval states,
 * verbatim, because a cooldown exists only once a version was approved or
 * rejected (§12 "approved and rejected historical concepts"). A composite
 * foreign key holds each cooldown's outcome equal to its approval's status.
 */
export const conceptOutcomeSchema = z.enum(["approved", "rejected"]);

export type ConceptOutcome = z.infer<typeof conceptOutcomeSchema>;

export const CONCEPT_OUTCOMES: readonly ConceptOutcome[] =
  conceptOutcomeSchema.options;

/**
 * Why a cooldown stopped being claimed before or at its end (§13): its
 * window elapsed, or the fingerprint that enforced it reached its own
 * retention end first. The second is the case the brief singles out — the
 * application must end and audit the cooldown rather than keep claiming an
 * unenforceable block — and the row-level CHECK makes it the only way a
 * cooldown can end early.
 */
export const cooldownEndReasonSchema = z.enum([
  "cooldown_elapsed",
  "fingerprint_retention_ended",
]);

export type CooldownEndReason = z.infer<typeof cooldownEndReasonSchema>;

export const COOLDOWN_END_REASONS: readonly CooldownEndReason[] =
  cooldownEndReasonSchema.options;

/** Keep an authored reuse reason useful in review without accepting essays. */
export const REUSE_REASON_MAX_LENGTH = 500;

export const reuseReasonSchema = z
  .string()
  .trim()
  .min(1, { error: "must explain why revisiting this concept is intentional" })
  .max(REUSE_REASON_MAX_LENGTH, {
    error: `must be at most ${REUSE_REASON_MAX_LENGTH} characters`,
  });

export type ReuseReason = z.infer<typeof reuseReasonSchema>;

/**
 * The complete browser-supplied reuse authorization: one target run, one
 * prior concept, and whether the authorization also covers an exact copy —
 * a separate decision from semantic reuse, because exact-copy protection has
 * its own lifetime and its own bypass rule (§13). Who may authorize is a
 * server-side read of the verified session against configured policy, never
 * part of this document (invariant 6).
 */
export const reuseAuthorizationSubmissionSchema = z
  .object({
    workflowId: generationWorkflowIdSchema,
    priorOutputId: generationOutputIdSchema,
    permitsExactCopy: z.boolean(),
    reason: reuseReasonSchema,
  })
  .strict();

export type ReuseAuthorizationSubmission = z.infer<
  typeof reuseAuthorizationSubmissionSchema
>;

/**
 * The audit vocabulary for creative memory, in the existing dotted namespace
 * style. A cooldown's start and end are audited separately from the approval
 * that caused it, because §13 makes every generation-history restriction
 * name the representation that enforces it — and its end is the record that
 * the application stopped claiming it.
 */
export const CREATIVE_MEMORY_AUDIT_ACTIONS = {
  cooldownStarted: "generation.cooldown.started",
  cooldownEnded: "generation.cooldown.ended",
  reuseAuthorized: "generation.reuse.authorized",
  reuseConsumed: "generation.reuse.consumed",
} as const;

/**
 * What a cooldown audit record may carry: the row, the outcome, the
 * fingerprint that enforces it, the policy that set the window, and the
 * window itself. `truncatedToFingerprintExpiry` records that the policy
 * promised a longer window than the fingerprint could enforce and the writer
 * shortened it rather than lie (§13).
 */
export const cooldownAuditMetadataSchema = z
  .object({
    cooldownId: z.uuid(),
    approvalId: z.uuid(),
    outputId: z.uuid(),
    fingerprintId: z.uuid(),
    policyId: z.uuid(),
    outcome: conceptOutcomeSchema,
    cooldownUntil: z.iso.datetime(),
    truncatedToFingerprintExpiry: z.boolean().optional(),
    endReason: cooldownEndReasonSchema.optional(),
  })
  .strict();

export type CooldownAuditMetadata = z.infer<typeof cooldownAuditMetadataSchema>;

/**
 * What a reuse audit record may carry: identifiers and the exact-copy flag.
 * The reason lives on the authorization row; the history says which row.
 * The row's key is spelled `reuseId` because `app/schemas/audit.ts` refuses
 * any metadata key containing "authorization" — the fragment that would let
 * an HTTP header leak into an append-only table — and a row identifier is not
 * worth an exception to that rule.
 */
export const reuseAuditMetadataSchema = z
  .object({
    reuseId: z.uuid(),
    workflowId: z.uuid(),
    priorOutputId: z.uuid(),
    permitsExactCopy: z.boolean(),
    consumedByAttemptId: z.uuid().optional(),
  })
  .strict();

export type ReuseAuditMetadata = z.infer<typeof reuseAuditMetadataSchema>;
