import { z } from "zod";

import {
  generationDeliverableKindSchema,
  generationOutputIdSchema,
} from "./generation";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe promotion to the Library (product brief
// §6.2, §13 `generated temporary -> promoted to Library`, invariants 1 and
// 2): the one explicit, authorized human action that makes a generated
// output permanent and admits its image files to the governed Library as
// references with a recorded generated origin. Nothing else — iteration,
// approval, export, download — has a path to permanence.

/** Keep an authored promotion reason useful in audit without accepting essays. */
export const PROMOTION_REASON_MAX_LENGTH = 500;

export const promotionReasonSchema = z
  .string()
  .trim()
  .min(1, { error: "must explain why this output becomes reference material" })
  .max(PROMOTION_REASON_MAX_LENGTH, {
    error: `must be at most ${PROMOTION_REASON_MAX_LENGTH} characters`,
  });

export type PromotionReason = z.infer<typeof promotionReasonSchema>;

/**
 * The complete browser-supplied promotion command. Approval state and
 * authority are never part of it: the server re-reads the output's decided
 * approval from current database truth and the actor's scope from the
 * verified session against configured policy (invariant 6, §27.4).
 */
export const promotionSubmissionSchema = z
  .object({
    outputId: generationOutputIdSchema,
    reason: promotionReasonSchema,
  })
  .strict();

export type PromotionSubmission = z.infer<typeof promotionSubmissionSchema>;

/**
 * The audit vocabulary for promotion, in the existing dotted namespace style.
 * `library.reference.approved` continues to record the Library side of the
 * same transaction for each promoted asset, exactly as it does for uploads.
 */
export const PROMOTION_AUDIT_ACTIONS = {
  promoted: "generation.output.promoted",
} as const;

/**
 * What a promotion audit record may carry: the version, the approval that
 * qualified it, and the Library assets it produced — identifiers only. The
 * reason lives on the audit-adjacent governance record the writer keeps; the
 * bytes stay where they were (§14: never overwritten, never re-exposed).
 */
export const promotionAuditMetadataSchema = z
  .object({
    outputId: z.uuid(),
    workflowId: z.uuid(),
    versionNumber: z.int().positive(),
    deliverableKind: generationDeliverableKindSchema,
    approvalId: z.uuid(),
    assetIds: z.array(z.uuid()).max(40),
  })
  .strict();

export type PromotionAuditMetadata = z.infer<
  typeof promotionAuditMetadataSchema
>;
