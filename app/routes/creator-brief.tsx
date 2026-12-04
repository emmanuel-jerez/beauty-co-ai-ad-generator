import { useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { parseCreatorBriefForm } from "~/features/creator-brief/creator-brief-form";
import { CreatorBriefFields } from "~/features/creator-brief/components/CreatorBriefFields/CreatorBriefFields";
import { creatorBriefFieldLabels } from "~/features/creator-brief/components/CreatorBriefFields/CreatorBriefFields.fields";
import { GenerationRequestPage } from "~/features/text-deliverables/components/GenerationRequestPage/GenerationRequestPage";
import type { GenerationRequestDeliverable } from "~/features/text-deliverables/components/GenerationRequestPage/GenerationRequestPage.types";
import { runTextDeliverableWorkspaceAction } from "~/features/text-deliverables/workspace-action.server";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import {
  loadGenerationWorkspace,
  type GenerationWorkspaceData,
} from "~/lib/generation/workspace.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";

// Registered in app/routes.ts at /creator-brief behind the protected layout.
// It was delivered unregistered while the parallel deliverable slices landed
// and keeps React Router's generic argument types from that time.

export function meta(): Array<{ title: string }> {
  return [{ title: "Creator brief · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export interface CreatorBriefWorkspaceData extends GenerationWorkspaceData {
  readonly upload: {
    readonly allowedContentTypes: ReturnType<
      typeof getStoragePolicy
    >["allowedContentTypes"];
    readonly maximumSizeInBytes: number;
  };
}

export async function loader({
  context,
}: LoaderFunctionArgs): Promise<CreatorBriefWorkspaceData> {
  const auth = requireAccessAuth(context);
  const workspace = await loadGenerationWorkspace(getDatabase(), auth);
  const policy = getStoragePolicy();
  return {
    ...workspace,
    recentWorkflows: workspace.recentWorkflows.filter(
      (workflow) => workflow.deliverableKind === "creator_brief",
    ),
    upload: {
      allowedContentTypes: policy.allowedContentTypes,
      maximumSizeInBytes: policy.maximumUploadSizeInBytes,
    },
  };
}

export async function action({
  request,
  context,
}: ActionFunctionArgs): Promise<
  DataWithResponseInit<TextDeliverableActionData> | Response
> {
  return runTextDeliverableWorkspaceAction({
    request,
    context,
    deliverableLabel: "creator brief",
    parseBrief: parseCreatorBriefForm,
    workflowPathFor: (workflowId) => `/creator-brief/${workflowId}`,
  });
}

// The source picker is a sibling of the request form (it contains its own
// search form) and submits its hidden field through this id, as does the
// primary action at the end of the sequence.
const REQUEST_FORM_ID = "creator-brief-request";

const DELIVERABLE: GenerationRequestDeliverable = {
  label: "Creator brief",
  lowerLabel: "creator brief",
  withArticle: "a creator brief",
  description:
    "Set the campaign context, define the platform, format, deadline, and talking points, and add the product and reference assets the creator should work from. The brief is written in the background as a run you can follow.",
};

const BRIEF_SUMMARY =
  "Give the angle, platform, format, duration, and deadline, then the talking points, shots, claims, and call to action the creator needs.";

const SOURCE_GUIDANCE =
  "Add the product and reference assets the creator should work from. References guide the visuals; the campaign context and brief decide what is said.";

export default function CreatorBriefWorkspace() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<TextDeliverableActionData>();
  return (
    <GenerationRequestPage
      formId={REQUEST_FORM_ID}
      deliverable={DELIVERABLE}
      workspace={loaderData}
      brief={{
        summary: BRIEF_SUMMARY,
        labels: creatorBriefFieldLabels,
        fields: <CreatorBriefFields />,
      }}
      sources={{ guidance: SOURCE_GUIDANCE, defaultPurpose: "product_visual" }}
      runPathFor={(workflowId) => `/creator-brief/${workflowId}`}
      actionData={actionData}
    />
  );
}
