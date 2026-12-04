import { useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { AdWorkflowPage } from "~/features/ad-deliverables/components/AdWorkflowPage/AdWorkflowPage";
import {
  loadAdWorkflowPage,
  runAdWorkflowAction,
  type AdWorkflowPageData,
} from "~/features/ad-deliverables/ad-workflow-route.server";
import type { AdActionData } from "~/features/ad-deliverables/ad-workspace-action.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

// Registered in app/routes.ts at /bof-ad/:workflowId behind the protected
// layout; the Workflow Center deep-links here.

export function meta(): Array<{ title: string }> {
  return [{ title: "Bottom-of-funnel ad run · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  params,
  context,
}: LoaderFunctionArgs): Promise<AdWorkflowPageData> {
  return loadAdWorkflowPage({
    context,
    workflowIdParam: params["workflowId"],
    kind: "bof_ad",
  });
}

export function action({
  request,
  params,
  context,
}: ActionFunctionArgs): Promise<DataWithResponseInit<AdActionData> | Response> {
  return runAdWorkflowAction({
    request,
    context,
    workflowIdParam: params["workflowId"],
    kind: "bof_ad",
  });
}

export default function BofAdWorkflowPage() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<AdActionData>();
  return (
    <AdWorkflowPage
      kind="bof_ad"
      loaderData={loaderData}
      actionData={actionData}
    />
  );
}
