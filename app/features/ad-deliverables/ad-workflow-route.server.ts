import { data, redirect } from "react-router";
import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import type { RouterContextProvider } from "react-router";

import { dispatchLaunchInBackground } from "~/features/text-deliverables/workspace-action.server";
import { hasAccessScope } from "~/lib/auth/access-scopes";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import { requestGenerationCancellation } from "~/lib/generation/lifecycle.server";
import {
  loadGenerationWorkflow,
  type GenerationWorkflowReadModel,
} from "~/lib/generation/workspace.server";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { generationWorkflowIdSchema } from "~/schemas/generation";

import { adWorkflowPath } from "./ad-deliverable-copy";
import type { AdDeliverableKind } from "./ad-deliverables.types";
import { decideAdRetry, type AdRetryDecision } from "./ad-retry-policy";
import { loadAdRetrySnapshot, retryAdGeneration } from "./ad-retry.server";
import type { AdActionData } from "./ad-workspace-action.server";

export interface AdWorkflowPageData extends GenerationWorkflowReadModel {
  readonly retry: AdRetryDecision;
}

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" } as const;

function notFound(): Response {
  return new Response("Generation workflow not found.", {
    status: 404,
    headers: PRIVATE_HEADERS,
  });
}

/**
 * Both run-page mutations are creator work, gated here at the action
 * (`rules/auth.md`) so cancel and retry agree with the page read, which
 * requires the same scope inside the shared workspace load. Retry's commit
 * boundary rechecks the scope independently; cancel has no other gate.
 */
function requireCreator(auth: AccessAuthContext): void {
  if (!hasAccessScope(auth.scopes, "creator")) {
    throw new Response("Creator access is required.", {
      status: 403,
      headers: PRIVATE_HEADERS,
    });
  }
}

/**
 * The owner-scoped durable page read behind one ad deliverable's run URL. The
 * shared read model already mints exact-path, short-lived reads only for the
 * files of the published accepted output; a run of any other deliverable kind
 * is a 404 here, and the retry decision rides along so the page can say
 * whether this run can be retried, and why not, without a second request.
 */
export async function loadAdWorkflowPage(input: {
  readonly context: Readonly<RouterContextProvider>;
  readonly workflowIdParam: string | undefined;
  readonly kind: AdDeliverableKind;
}): Promise<AdWorkflowPageData> {
  const workflowId = generationWorkflowIdSchema.safeParse(
    input.workflowIdParam,
  );
  if (!workflowId.success) throw notFound();
  const readModel = await loadGenerationWorkflow(
    getDatabase(),
    createBlobGateway(getBlobOidcCredentials()),
    requireAccessAuth(input.context),
    workflowId.data,
    new Date(),
  );
  if (readModel.workflow.deliverableKind !== input.kind) throw notFound();
  return {
    ...readModel,
    retry: decideAdRetry(input.kind, readModel.workflow, readModel.sources),
  };
}

/**
 * The two owner actions a run page offers: cancel an active run, or retry a
 * terminally unsuccessful one as a fresh committed run rebuilt from its
 * persisted brief and sources. Retry conflicts come back as authored 409
 * feedback rather than an error page, because "this run cannot be retried" is
 * an answer, not a failure.
 */
export async function runAdWorkflowAction(input: {
  readonly request: Request;
  readonly context: Readonly<RouterContextProvider>;
  readonly workflowIdParam: string | undefined;
  readonly kind: AdDeliverableKind;
}): Promise<DataWithResponseInit<AdActionData> | Response> {
  const workflowId = generationWorkflowIdSchema.safeParse(
    input.workflowIdParam,
  );
  if (!workflowId.success) throw notFound();
  const auth = requireAccessAuth(input.context);
  requireCreator(auth);
  const db = getDatabase();
  const form = await input.request.formData();
  const intent = form.get("intent");

  if (intent === "cancel") {
    // Owner-and-kind scoped existence check before the state mutation; the
    // lifecycle CAS itself decides whether cancellation still applies.
    await loadAdRetrySnapshot(db, auth, input.kind, workflowId.data);
    await requestGenerationCancellation(db, {
      workflowId: workflowId.data,
      cancellationActorUserId: auth.userId,
      now: new Date(),
    });
    return redirect(adWorkflowPath(input.kind, workflowId.data), {
      headers: PRIVATE_HEADERS,
    });
  }

  if (intent === "retry") {
    try {
      const committed = await retryAdGeneration(
        db,
        auth,
        input.kind,
        workflowId.data,
        new Date(),
      );
      dispatchLaunchInBackground();
      return redirect(adWorkflowPath(input.kind, committed.workflowId), {
        headers: PRIVATE_HEADERS,
      });
    } catch (error: unknown) {
      if (error instanceof Response && error.status === 409) {
        return data(
          {
            success: false as const,
            intent: "retry" as const,
            error: await retryConflictMessage(error),
          },
          { status: 409, headers: PRIVATE_HEADERS },
        );
      }
      throw error;
    }
  }

  return data(
    {
      success: false as const,
      intent: "retry" as const,
      error: "The requested workflow action is not supported.",
    },
    { status: 400, headers: PRIVATE_HEADERS },
  );
}

async function retryConflictMessage(error: Response): Promise<string> {
  const body = await error.text();
  return body === "" ? "This run cannot be retried." : body;
}
