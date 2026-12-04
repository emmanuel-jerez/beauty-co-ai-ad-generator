import type { UNSAFE_DataWithResponseInit as DataWithResponseInit } from "react-router";

import type { Route } from "./+types/workflows";
import { WorkflowCenterFilters } from "~/features/workflows/components/WorkflowCenterFilters/WorkflowCenterFilters";
import { WorkflowCenterList } from "~/features/workflows/components/WorkflowCenterList/WorkflowCenterList";
import {
  runWorkflowCenterAction,
  type WorkflowCenterActionData,
} from "~/features/workflows/workflow-center-action.server";
import {
  isActiveWorkflowStatus,
  readWorkflowCenterFilter,
} from "~/features/workflows/workflow-center-policy";
import { useWorkflowCenterRevalidation } from "~/features/workflows/workflow-center-revalidation";
import {
  loadWorkflowCenter,
  type WorkflowCenterData,
} from "~/features/workflows/workflow-center.server";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

export function meta(): Array<{ title: string }> {
  return [{ title: "Workflow Center · Beauty Co. Creative Workspace" }];
}

// This page lists a person's own generation runs and their failure
// classifications. Nothing about it may be held by a shared cache, and
// app/routes/protected-route-cache.test.ts fails the build if this export goes
// missing.
export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export async function loader({
  request,
  context,
}: Route.LoaderArgs): Promise<WorkflowCenterData> {
  const filter = readWorkflowCenterFilter(new URL(request.url).searchParams);
  // The wall's context, never anything the browser sent: the list is scoped to
  // this person by Neon's UUID for them (invariant 6).
  return loadWorkflowCenter(getDatabase(), requireAccessAuth(context), filter);
}

export function action({
  request,
  context,
}: Route.ActionArgs): Promise<
  DataWithResponseInit<WorkflowCenterActionData> | Response
> {
  return runWorkflowCenterAction({ request, context });
}

export default function WorkflowCenter({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  useWorkflowCenterRevalidation(
    loaderData.rows.some((row) => isActiveWorkflowStatus(row.status)),
  );
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="grid gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          Workflow Center
        </h1>
        <p className="text-muted-foreground">
          Track every generation you have started, open finished creative, and
          see when a run can be cancelled or tried again.
        </p>
      </header>
      <WorkflowCenterFilters
        isVisible={loaderData.counts.all > 0}
        current={loaderData.filter}
        counts={loaderData.counts}
      />
      <WorkflowCenterList
        rows={loaderData.rows}
        hasAnyWorkflows={loaderData.counts.all > 0}
        filter={loaderData.filter}
        actionData={actionData}
      />
    </main>
  );
}
