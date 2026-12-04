import { useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { parseAdvertorialBriefForm } from "~/features/advertorial/advertorial-brief-form";
import { AdvertorialBriefFields } from "~/features/advertorial/components/AdvertorialBriefFields/AdvertorialBriefFields";
import { advertorialBriefFieldLabels } from "~/features/advertorial/components/AdvertorialBriefFields/AdvertorialBriefFields.fields";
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

// Registered in app/routes.ts at /advertorial behind the protected layout. It
// was delivered unregistered while the parallel deliverable slices landed and
// keeps React Router's generic argument types from that time.

export function meta(): Array<{ title: string }> {
  return [{ title: "Advertorial · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export interface AdvertorialWorkspaceData extends GenerationWorkspaceData {
  readonly upload: {
    readonly allowedContentTypes: ReturnType<
      typeof getStoragePolicy
    >["allowedContentTypes"];
    readonly maximumSizeInBytes: number;
  };
}

export async function loader({
  context,
}: LoaderFunctionArgs): Promise<AdvertorialWorkspaceData> {
  const auth = requireAccessAuth(context);
  const workspace = await loadGenerationWorkspace(getDatabase(), auth);
  const policy = getStoragePolicy();
  return {
    ...workspace,
    recentWorkflows: workspace.recentWorkflows.filter(
      (workflow) => workflow.deliverableKind === "advertorial",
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
    deliverableLabel: "advertorial",
    parseBrief: parseAdvertorialBriefForm,
    workflowPathFor: (workflowId) => `/advertorial/${workflowId}`,
  });
}

// The source picker is a sibling of the request form (it contains its own
// search form) and submits its hidden field through this id, as does the
// primary action at the end of the sequence.
const REQUEST_FORM_ID = "advertorial-request";

const DELIVERABLE: GenerationRequestDeliverable = {
  label: "Advertorial",
  lowerLabel: "advertorial",
  withArticle: "an advertorial",
  description:
    "Set the campaign context, describe the story and claims, and add the benchmark advertorials it should learn from. The advertorial is written in the background as a run you can follow.",
};

const BRIEF_SUMMARY =
  "Give the angle, then any offer, structure, target length, supporting claims, and restrictions the advertorial must follow.";

const SOURCE_GUIDANCE =
  "Add benchmark advertorials to emulate and any survey or supporting data. References guide tone and structure; the campaign context and brief decide what is said.";

export default function AdvertorialWorkspace() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<TextDeliverableActionData>();
  return (
    <GenerationRequestPage
      formId={REQUEST_FORM_ID}
      deliverable={DELIVERABLE}
      workspace={loaderData}
      brief={{
        summary: BRIEF_SUMMARY,
        labels: advertorialBriefFieldLabels,
        fields: <AdvertorialBriefFields />,
      }}
      sources={{
        guidance: SOURCE_GUIDANCE,
        defaultPurpose: "benchmark_reference",
      }}
      runPathFor={(workflowId) => `/advertorial/${workflowId}`}
      actionData={actionData}
    />
  );
}
