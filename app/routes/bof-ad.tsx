import { useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { AdWorkspacePage } from "~/features/ad-deliverables/components/AdWorkspacePage/AdWorkspacePage";
import {
  runAdWorkspaceAction,
  type AdActionData,
} from "~/features/ad-deliverables/ad-workspace-action.server";
import {
  loadAdWorkspacePage,
  type AdWorkspacePageData,
} from "~/features/ad-deliverables/ad-workspace.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

// Registered in app/routes.ts at /bof-ad behind the protected layout. It was
// delivered unregistered while the parallel deliverable slices landed and
// keeps React Router's generic argument types from that time.

export function meta(): Array<{ title: string }> {
  return [{ title: "Bottom-of-funnel ad · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  context,
}: LoaderFunctionArgs): Promise<AdWorkspacePageData> {
  return loadAdWorkspacePage({ context, kind: "bof_ad" });
}

export function action({
  request,
  context,
}: ActionFunctionArgs): Promise<DataWithResponseInit<AdActionData> | Response> {
  return runAdWorkspaceAction({ request, context, kind: "bof_ad" });
}

export default function BofAdWorkspace() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<AdActionData>();
  return (
    <AdWorkspacePage
      kind="bof_ad"
      loaderData={loaderData}
      actionData={actionData}
    />
  );
}
