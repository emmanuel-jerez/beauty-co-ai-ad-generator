import { z } from "zod";

import {
  generationDeliverableKindSchema,
  generationOutputIdSchema,
} from "./generation";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe §20's `approvals`: one request that a
// specific immutable output version be judged, and the one human decision it
// receives (product brief §6.6, §13 `generated temporary -> approved final`,
// §17). The rows are the approval queue's truth and the input every later
// governance step reads — promotion, export, and creative memory all ask
// "was this exact version approved" here and nowhere else.
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

export const approvalIdSchema = z.uuid().brand<"ApprovalId">();
export type ApprovalId = z.infer<typeof approvalIdSchema>;

/**
 * Where an approval stands. Three states, and deliberately no `withdrawn` or
 * `superseded`: a request is open until a reviewer decides it, and the
 * decision is final for that version. Changing one's mind about an output is
 * an iteration — a new version with its own request — not an edit to the
 * record of what was decided about this one (§17).
 */
export const approvalStatusSchema = z.enum([
  "requested",
  "approved",
  "rejected",
]);

export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const APPROVAL_STATUSES: readonly ApprovalStatus[] =
  approvalStatusSchema.options;

/** The two states that name a decider, a decision time, and possibly feedback. */
export const DECIDED_APPROVAL_STATUSES: readonly ApprovalStatus[] = [
  "approved",
  "rejected",
];

/**
 * The legal moves, forward-only. Postgres holds the *states* (a decided row
 * names its decider; one open and one decided row per output); this map is
 * the authority on the *transition*, guarded by the writer's expected-current
 * value and proven by the database suite.
 */
export const APPROVAL_TRANSITIONS: Readonly<
  Record<ApprovalStatus, readonly ApprovalStatus[]>
> = {
  requested: ["approved", "rejected"],
  approved: [],
  rejected: [],
};

export function canTransitionApprovalStatus(
  from: ApprovalStatus,
  to: ApprovalStatus,
): boolean {
  return APPROVAL_TRANSITIONS[from].includes(to);
}

/**
 * What a reviewer says about a version. Required on rejection, because a
 * rejection with no reason gives the creator nothing to iterate on — the
 * rejection feedback is the prefilled input for the next iteration (§6.6,
 * §12). Optional on approval. Bounded like iteration feedback and for the
 * same reason.
 */
export const APPROVAL_FEEDBACK_MAX_LENGTH = 2_000;

export const approvalFeedbackSchema = z
  .string()
  .trim()
  .min(1, { error: "must not be blank" })
  .max(APPROVAL_FEEDBACK_MAX_LENGTH, {
    error: `must be at most ${APPROVAL_FEEDBACK_MAX_LENGTH} characters`,
  });

export type ApprovalFeedback = z.infer<typeof approvalFeedbackSchema>;

/**
 * The complete browser-supplied request. Ownership and visibility are never
 * part of it: the server re-reads the output from current database truth and
 * confirms the actor owns the run that produced it (invariant 6).
 */
export const approvalRequestSubmissionSchema = z
  .object({ outputId: generationOutputIdSchema })
  .strict();

export type ApprovalRequestSubmission = z.infer<
  typeof approvalRequestSubmissionSchema
>;

/**
 * The complete browser-supplied decision. The words are commands, not
 * persisted states, exactly as the Library review form's are. Authority is
 * never part of it — who may decide is a server-side read of the verified
 * session against the configured policy (invariant 6, §27.4).
 */
export const approvalDecisionSubmissionSchema = z.discriminatedUnion(
  "decision",
  [
    z
      .object({
        decision: z.literal("approve"),
        approvalId: approvalIdSchema,
        feedback: approvalFeedbackSchema.optional(),
      })
      .strict(),
    z
      .object({
        decision: z.literal("reject"),
        approvalId: approvalIdSchema,
        feedback: approvalFeedbackSchema,
      })
      .strict(),
  ],
);

export type ApprovalDecisionSubmission = z.infer<
  typeof approvalDecisionSubmissionSchema
>;

/**
 * The audit vocabulary for approvals, in the existing dotted namespace style.
 * One spelling, exported, so every writer and every history search agree.
 */
export const APPROVAL_AUDIT_ACTIONS = {
  requested: "generation.approval.requested",
  approved: "generation.approval.approved",
  rejected: "generation.approval.rejected",
} as const;

/**
 * What an approval audit record may carry: identifiers and the version
 * ordinal, never the feedback or the content judged. The feedback lives on
 * the approval row; the history says which row (`app/schemas/audit.ts`).
 */
export const approvalAuditMetadataSchema = z
  .object({
    approvalId: z.uuid(),
    outputId: z.uuid(),
    workflowId: z.uuid(),
    versionNumber: z.int().positive(),
    deliverableKind: generationDeliverableKindSchema,
  })
  .strict();

export type ApprovalAuditMetadata = z.infer<typeof approvalAuditMetadataSchema>;
