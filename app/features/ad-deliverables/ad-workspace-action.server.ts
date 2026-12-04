import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";
import type { RouterContextProvider } from "react-router";

import {
  runTextDeliverableWorkspaceAction,
  type TextDeliverableActionData,
} from "~/features/text-deliverables/workspace-action.server";

import { parseAdBriefForm } from "./ad-brief-form";
import { AD_DELIVERABLES, adWorkflowPath } from "./ad-deliverable-copy";
import type { AdDeliverableKind } from "./ad-deliverables.types";

/** The same authored feedback shape every deliverable request page renders. */
export type AdActionData = TextDeliverableActionData;

/**
 * The one request-form action both ad workspaces share: the shared
 * search-or-commit action with this deliverable's form mapping and paths.
 * User-correctable commit refusals are normalized by that shared boundary, so
 * all four standalone deliverables preserve their form and return to the
 * affected context, brief, or sources field. Authorization, configuration,
 * and real failures still surface as-is.
 */
export async function runAdWorkspaceAction(input: {
  readonly request: Request;
  readonly context: Readonly<RouterContextProvider>;
  readonly kind: AdDeliverableKind;
}): Promise<DataWithResponseInit<AdActionData> | Response> {
  return runTextDeliverableWorkspaceAction({
    request: input.request,
    context: input.context,
    deliverableLabel: AD_DELIVERABLES[input.kind].label.toLowerCase(),
    parseBrief: (form) => parseAdBriefForm(input.kind, form),
    workflowPathFor: (workflowId) => adWorkflowPath(input.kind, workflowId),
  });
}
