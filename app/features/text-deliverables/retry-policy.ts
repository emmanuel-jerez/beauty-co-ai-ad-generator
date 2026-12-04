import type { generationSources, generationWorkflows } from "~/lib/db/schema";
import {
  generationBriefContextSchema,
  type GenerationRequestSubmission,
  type GenerationSourceSelection,
} from "~/schemas/generation";

/**
 * Feature-owned retry policy for the two text-first deliverables (plan MR-05).
 *
 * Two retry layers exist, and this module owns only the second. Inside one
 * run, the kernel's bounded attempt loop is the active-cycle retry: each new
 * attempt is a new immutable version that receives the earlier attempts as
 * avoidance context, and the workflow-scoped fingerprints and concept
 * reservations make a repeated concept ineligible within that cycle. Once a
 * run is terminally failed or cancelled — terminal states the launch state
 * machine never reopens — this policy lets its owner start a fresh committed
 * run from the run's own persisted truth, never from browser-resubmitted
 * context. The fresh run is a new active cycle with its own attempt lineage;
 * cross-cycle cooldown against historical concepts is deliberately Phase 4.
 * Conversational refinement with feedback is also Phase 4; this policy
 * accepts no edits.
 */
export type TextDeliverableKind = "advertorial" | "creator_brief";

type WorkflowRow = typeof generationWorkflows.$inferSelect;
type SourceRow = typeof generationSources.$inferSelect;

export type RetryWorkflowSnapshot = Pick<
  WorkflowRow,
  | "id"
  | "status"
  | "deliverableKind"
  | "productId"
  | "audienceId"
  | "funnelId"
  | "briefContext"
>;

export type RetrySourceSnapshot = Pick<
  SourceRow,
  "kind" | "purpose" | "selectionMethod" | "assetId" | "pastedText"
>;

export type TextDeliverableRetryDecision =
  | { readonly eligible: true }
  | {
      readonly eligible: false;
      readonly reason:
        "not_terminal" | "temporary_upload_consumed" | "brief_invalid";
      readonly message: string;
    };

/** The facts a retry decision reads — structural, so the durable read model
 * and the snapshot rows both qualify without a second projection. */
export interface RetryDecisionWorkflow {
  readonly status: string;
  readonly deliverableKind: string;
  readonly briefContext: unknown;
}

/**
 * Whether this run can be retried as-is. Only a terminally unsuccessful run
 * qualifies: a completed run's next step is Phase 4 iteration, and an active
 * run already owns the cycle. A run that consumed a temporary workflow upload
 * cannot be replayed faithfully — that upload is single-use and scoped to the
 * run that spent it — so the honest answer is a refusal that says why, not a
 * silently smaller source set.
 */
export function decideTextDeliverableRetry(
  kind: TextDeliverableKind,
  workflow: RetryDecisionWorkflow,
  sources: readonly { readonly kind: string }[],
): TextDeliverableRetryDecision {
  if (workflow.status !== "failed" && workflow.status !== "cancelled") {
    return {
      eligible: false,
      reason: "not_terminal",
      message: "Only a failed or cancelled run can be retried.",
    };
  }
  const brief = generationBriefContextSchema.safeParse(workflow.briefContext);
  if (
    !brief.success ||
    brief.data.deliverableKind !== kind ||
    workflow.deliverableKind !== kind
  ) {
    return {
      eligible: false,
      reason: "brief_invalid",
      message: "The stored brief no longer matches this deliverable.",
    };
  }
  if (sources.some((source) => source.kind === "workflow_input")) {
    return {
      eligible: false,
      reason: "temporary_upload_consumed",
      message:
        "This run used a temporary upload, which is bound to one run. Start a new request with a fresh upload.",
    };
  }
  return { eligible: true };
}

/**
 * The exact resubmission for an eligible retry. The result still passes
 * through the shared commit boundary, which revalidates governed context,
 * budgets, and every source against current database truth (invariant 6).
 */
export function buildTextDeliverableRetrySubmission(
  kind: TextDeliverableKind,
  workflow: RetryWorkflowSnapshot,
  sources: readonly RetrySourceSnapshot[],
): GenerationRequestSubmission {
  const decision = decideTextDeliverableRetry(kind, workflow, sources);
  if (!decision.eligible) {
    throw new Response(decision.message, {
      status: 409,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const briefContext = generationBriefContextSchema.parse(
    workflow.briefContext,
  );
  return {
    productId: workflow.productId,
    audienceId: workflow.audienceId,
    funnelId: workflow.funnelId,
    briefContext,
    sources: sources.map((source) => retrySourceSelection(source)),
  };
}

function retrySourceSelection(
  source: RetrySourceSnapshot,
): GenerationSourceSelection {
  if (source.kind === "pasted_text") {
    if (source.pastedText === null) {
      throw retrySourceConflict();
    }
    return {
      kind: "pasted_text",
      text: source.pastedText,
      purpose: source.purpose,
    };
  }
  if (source.kind !== "library_reference" || source.assetId === null) {
    throw retrySourceConflict();
  }
  // The original discovery method is provenance and carries over verbatim; a
  // retry does not turn a semantic discovery into an exact pick.
  return {
    kind: "library_reference",
    assetId: source.assetId,
    purpose: source.purpose,
    selectionMethod: source.selectionMethod,
  };
}

function retrySourceConflict(): Response {
  return new Response(
    "A source on the original run can no longer be re-selected.",
    { status: 409, headers: { "Cache-Control": "private, no-store" } },
  );
}
