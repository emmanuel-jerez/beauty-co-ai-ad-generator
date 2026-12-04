import { data, redirect } from "react-router";
import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import type { RouterContextProvider } from "react-router";

import { isAdDeliverableKind } from "~/features/ad-deliverables/ad-deliverable-copy";
import { retryAdGeneration } from "~/features/ad-deliverables/ad-retry.server";
import { retryTextDeliverableGeneration } from "~/features/text-deliverables/retry.server";
import { dispatchLaunchInBackground } from "~/features/text-deliverables/workspace-action.server";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { requestGenerationCancellation } from "~/lib/generation/lifecycle.server";
import { generationWorkflowIdSchema } from "~/schemas/generation";

import {
  readWorkflowCenterFilter,
  workflowCenterPath,
} from "./workflow-center-policy";
import { loadOwnedWorkflowSummary } from "./workflow-center.server";
import { workflowRunPath } from "./workflow-deliverables";

export type WorkflowCenterActionData = {
  readonly success: false;
  readonly intent: "cancel" | "retry";
  /** The run the feedback is about, so the list can show it beside that row. */
  readonly workflowId: string | null;
  readonly error: string;
};

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" } as const;

function notFound(): Response {
  return new Response("Generation workflow not found.", {
    status: 404,
    headers: PRIVATE_HEADERS,
  });
}

/**
 * The two owner actions the Workflow Center offers for any deliverable:
 * cancel an active run, or retry a terminally unsuccessful one as a fresh
 * committed run. Neither adds a mechanism of its own. Cancellation is the
 * shared lifecycle compare-and-swap, whose terminal winner is final — a
 * completed run asked to cancel stays completed, and a provider result that
 * arrives after cancellation wins is never published. Retry dispatches to the
 * feature that owns the run's kind, so the same eligibility, persisted-truth
 * rebuild, and audit lineage apply here as on the run's own page; the fresh
 * run is where the redirect lands, so the person sees the retry they started.
 */
export async function runWorkflowCenterAction(input: {
  readonly request: Request;
  readonly context: Readonly<RouterContextProvider>;
}): Promise<DataWithResponseInit<WorkflowCenterActionData> | Response> {
  const auth = requireAccessAuth(input.context);
  const db = getDatabase();
  const form = await input.request.formData();
  const intent = form.get("intent");
  const workflowId = generationWorkflowIdSchema.safeParse(
    form.get("workflowId"),
  );
  if (intent !== "cancel" && intent !== "retry") {
    return data(
      {
        success: false as const,
        intent: "retry" as const,
        workflowId: null,
        error: "The requested workflow action is not supported.",
      },
      { status: 400, headers: PRIVATE_HEADERS },
    );
  }
  if (!workflowId.success) throw notFound();
  // Ownership and kind come from the row, never the form: the scope check and
  // the owner filter run before any state changes.
  const summary = await loadOwnedWorkflowSummary(db, auth, workflowId.data);

  if (intent === "cancel") {
    await requestGenerationCancellation(db, {
      workflowId: summary.id,
      cancellationActorUserId: auth.userId,
      now: new Date(),
    });
    const filter = readWorkflowCenterFilter(
      new URL(input.request.url).searchParams,
    );
    return redirect(workflowCenterPath(filter), { headers: PRIVATE_HEADERS });
  }

  try {
    const now = new Date();
    const committed = isAdDeliverableKind(summary.deliverableKind)
      ? await retryAdGeneration(
          db,
          auth,
          summary.deliverableKind,
          summary.id,
          now,
        )
      : await retryTextDeliverableGeneration(
          db,
          auth,
          summary.deliverableKind,
          summary.id,
          now,
        );
    dispatchLaunchInBackground();
    return redirect(
      workflowRunPath(summary.deliverableKind, committed.workflowId),
      { headers: PRIVATE_HEADERS },
    );
  } catch (error: unknown) {
    if (error instanceof Response && error.status === 409) {
      return data(
        {
          success: false as const,
          intent: "retry" as const,
          workflowId: summary.id,
          error: await retryConflictMessage(error),
        },
        { status: 409, headers: PRIVATE_HEADERS },
      );
    }
    throw error;
  }
}

async function retryConflictMessage(error: Response): Promise<string> {
  const body = await error.text();
  return body === "" ? "This run cannot be retried." : body;
}
