import { waitUntil } from "@vercel/functions";
import { data } from "react-router";
import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import type { RouterContextProvider } from "react-router";
import { ZodError } from "zod";

import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { dispatchImmediateGenerationLaunch } from "~/lib/generation/launch-dispatch.server";
import { commitGenerationRequest } from "~/lib/generation/request.server";
import { GenerationRequestFormRefusal } from "~/lib/generation/request-refusal.server";
import { searchGenerationLibrary } from "~/lib/generation/search.server";
import { logFailure } from "~/lib/observability/failure-log.server";
import type { GenerationBriefContext } from "~/schemas/generation";

import {
  briefFormIssues,
  readFormJson,
  readFormString,
  textDeliverableFormErrorStatus,
} from "./form-values";

export type TextDeliverableActionData =
  | {
      readonly success: true;
      readonly intent: "search";
      readonly results: Awaited<ReturnType<typeof searchGenerationLibrary>>;
    }
  | {
      readonly success: false;
      readonly intent: "search" | "start" | "retry";
      readonly error: string;
      readonly issues?: readonly string[];
    };

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" } as const;

/**
 * The one request-form action both text-deliverable workspaces share: an
 * authorized semantic Library search, or a structured request commit. The
 * commit is atomic with its launch outbox event (invariant 9) and returns
 * before the durable workflow runs; the immediate dispatch afterwards is
 * best-effort background work whose durable fallback is the scheduled
 * generation-launch recovery lane.
 */
export async function runTextDeliverableWorkspaceAction(input: {
  readonly request: Request;
  readonly context: Readonly<RouterContextProvider>;
  readonly deliverableLabel: string;
  readonly parseBrief: (form: FormData) => GenerationBriefContext;
  readonly workflowPathFor: (workflowId: string) => string;
}): Promise<DataWithResponseInit<TextDeliverableActionData> | Response> {
  const auth = requireAccessAuth(input.context);
  const form = await input.request.formData();
  if (form.get("intent") === "search") {
    try {
      const results = await searchGenerationLibrary(
        getDatabase(),
        auth,
        { query: form.get("query"), maxResults: 10 },
        input.request.signal,
      );
      return data(
        { success: true as const, intent: "search" as const, results },
        { headers: PRIVATE_HEADERS },
      );
    } catch (error: unknown) {
      if (error instanceof Response) throw error;
      if (textDeliverableFormErrorStatus(error) !== null) {
        return data(
          {
            success: false as const,
            intent: "search" as const,
            error: "Enter a valid search query.",
          },
          { status: 400, headers: PRIVATE_HEADERS },
        );
      }
      logFailure({
        scope: "generation/library-search",
        summary: "library search failed",
        error,
      });
      return data(
        {
          success: false as const,
          intent: "search" as const,
          error: "Library search is unavailable.",
        },
        { status: 503, headers: PRIVATE_HEADERS },
      );
    }
  }

  try {
    const committed = await commitGenerationRequest(
      getDatabase(),
      auth,
      {
        productId: readFormString(form, "productId"),
        audienceId: readFormString(form, "audienceId"),
        funnelId: readFormString(form, "funnelId"),
        briefContext: input.parseBrief(form),
        sources: readFormJson(form, "sources"),
      },
      new Date(),
    );
    dispatchLaunchInBackground();
    return new Response(null, {
      status: 303,
      headers: {
        Location: input.workflowPathFor(committed.workflowId),
        ...PRIVATE_HEADERS,
      },
    });
  } catch (error: unknown) {
    if (error instanceof GenerationRequestFormRefusal) {
      return formRefusalFeedback(input.deliverableLabel, error);
    }
    if (error instanceof Response) throw error;
    if (textDeliverableFormErrorStatus(error) === null) throw error;
    return data(
      {
        success: false as const,
        intent: "start" as const,
        error: `The ${input.deliverableLabel} request was not committed. Check the brief fields and selected sources.`,
        ...(error instanceof ZodError
          ? { issues: briefFormIssues(error) }
          : { issues: [error instanceof Error ? error.message : "invalid"] }),
      },
      { status: 400, headers: PRIVATE_HEADERS },
    );
  }
}

async function formRefusalFeedback(
  deliverableLabel: string,
  refusal: GenerationRequestFormRefusal,
): Promise<DataWithResponseInit<TextDeliverableActionData>> {
  const issues = refusal.issues;
  const message = await refusal.text();
  return data(
    {
      success: false as const,
      intent: "start" as const,
      error:
        issues.length === 0
          ? message || "The request was not committed."
          : `The ${deliverableLabel} request was not committed. Check the affected fields and try again.`,
      ...(issues.length === 0 ? {} : { issues }),
    },
    { status: refusal.status, headers: PRIVATE_HEADERS },
  );
}

/**
 * Attempt the just-committed launch without holding the response open. Both
 * failure paths are logged and safe: the committed outbox event remains the
 * durable recovery path either way.
 */
export function dispatchLaunchInBackground(): void {
  const background = dispatchImmediateGenerationLaunch(getDatabase()).catch(
    (error: unknown) => {
      logFailure({
        scope: "generation/request-launch",
        summary:
          "immediate generation launch failed; scheduled recovery remains pending",
        error,
      });
    },
  );
  try {
    waitUntil(background);
  } catch (error: unknown) {
    logFailure({
      scope: "generation/request-launch",
      summary: "request-scoped background registration was unavailable",
      error,
    });
  }
}
