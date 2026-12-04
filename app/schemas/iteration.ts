import { z } from "zod";

import {
  generationDeliverableKindSchema,
  generationOutputIdSchema,
} from "./generation";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe conversational iteration (product brief
// §6.4, §12, §13 `generated temporary -> iterated`): a creator refines one
// visible output version with bounded feedback, and the system commits a
// fresh run that names that parent and that feedback before any provider
// call. The Phase 4 plan settled where that intent lives (lead L-1): two
// columns on `generation_workflows`, held together by a CHECK, so a child's
// lineage is durable from the moment its request commits — never a field
// smuggled into the structured campaign context, which §12 says the
// iteration must preserve unchanged.

/**
 * What the creator wants changed. Bounded like an approval's feedback and
 * for the same reason: it is refinement context the model receives and the
 * run page shows beside the version it produced, not an essay.
 */
export const ITERATION_FEEDBACK_MAX_LENGTH = 2_000;

export const iterationFeedbackSchema = z
  .string()
  .trim()
  .min(1, { error: "must say what to change" })
  .max(ITERATION_FEEDBACK_MAX_LENGTH, {
    error: `must be at most ${ITERATION_FEEDBACK_MAX_LENGTH} characters`,
  });

export type IterationFeedback = z.infer<typeof iterationFeedbackSchema>;

/**
 * The complete browser-supplied iterate command. Ownership, deliverable kind,
 * visibility, and source validity are never part of it: the server re-reads
 * the parent output from current database truth and reauthorizes the actor
 * (invariant 6, plan initiative invariants).
 */
export const generationIterationSubmissionSchema = z
  .object({
    parentOutputId: generationOutputIdSchema,
    feedback: iterationFeedbackSchema,
  })
  .strict();

export type GenerationIterationSubmission = z.infer<
  typeof generationIterationSubmissionSchema
>;

/**
 * The audit vocabulary for iteration, in the existing dotted namespace style
 * (`generation.workflow.requested`, `generation.workflow.retried`). One
 * spelling, exported, so every writer and every history search agree.
 */
export const ITERATION_AUDIT_ACTIONS = {
  iterated: "generation.workflow.iterated",
} as const;

/**
 * What an iteration audit record may carry: identifiers only. The feedback
 * itself lives on the workflow row it drives; an audit record describes what
 * happened rather than copying it (`app/schemas/audit.ts`).
 */
export const iterationAuditMetadataSchema = z
  .object({
    deliverableKind: generationDeliverableKindSchema,
    parentOutputId: z.uuid(),
    parentWorkflowId: z.uuid(),
    launchEventId: z.uuid(),
  })
  .strict();

export type IterationAuditMetadata = z.infer<
  typeof iterationAuditMetadataSchema
>;
