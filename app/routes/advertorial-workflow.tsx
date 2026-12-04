import { Link, useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { AdvertorialOutputView } from "~/features/advertorial/components/AdvertorialOutputView/AdvertorialOutputView";
import { AttemptTimeline } from "~/features/text-deliverables/components/AttemptTimeline/AttemptTimeline";
import { RunLifecyclePanel } from "~/features/text-deliverables/components/RunLifecyclePanel/RunLifecyclePanel";
import { RunProvenancePanel } from "~/features/text-deliverables/components/RunProvenancePanel/RunProvenancePanel";
import {
  acceptedOutputOf,
  useActiveRunRevalidation,
} from "~/features/text-deliverables/run-page";
import {
  loadTextDeliverableWorkflowPage,
  runTextDeliverableWorkflowAction,
  type TextDeliverableWorkflowPageData,
} from "~/features/text-deliverables/workflow-route.server";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";

// Registered in app/routes.ts at /advertorial/:workflowId behind the protected
// layout; the Workflow Center deep-links here.

export function meta(): Array<{ title: string }> {
  return [{ title: "Advertorial run · Beauty Co. Creative Workspace" }];
}

export function headers({
  loaderHeaders,
}: HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

export function loader({
  params,
  context,
}: LoaderFunctionArgs): Promise<TextDeliverableWorkflowPageData> {
  return loadTextDeliverableWorkflowPage({
    context,
    workflowIdParam: params["workflowId"],
    kind: "advertorial",
  });
}

export async function action({
  request,
  params,
  context,
}: ActionFunctionArgs): Promise<
  DataWithResponseInit<TextDeliverableActionData> | Response
> {
  return runTextDeliverableWorkflowAction({
    request,
    context,
    workflowIdParam: params["workflowId"],
    kind: "advertorial",
    workflowPathFor: (workflowId) => `/advertorial/${workflowId}`,
  });
}

export default function AdvertorialWorkflowPage() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<TextDeliverableActionData>();
  useActiveRunRevalidation(loaderData.workflow.status);
  const accepted = acceptedOutputOf(loaderData);
  const briefContext = loaderData.workflow.briefContext;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="grid gap-2">
        <Link className="w-fit text-sm underline" to="/advertorial">
          Back to advertorial requests
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          Advertorial run
        </h1>
        <RunLifecyclePanel
          workflow={loaderData.workflow}
          retry={loaderData.retry}
          actionData={actionData}
        />
      </header>

      <BriefSummary briefContext={briefContext} />

      <section className="grid gap-3" aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="text-xl font-semibold">
          Durable progress
        </h2>
        <AttemptTimeline attempts={loaderData.attempts} />
      </section>

      <section className="grid gap-3" aria-labelledby="output-heading">
        <h2 id="output-heading" className="text-xl font-semibold">
          Accepted advertorial
        </h2>
        {accepted !== undefined &&
        accepted.output.content.deliverableKind === "advertorial" ? (
          <>
            <p className="text-sm text-muted-foreground">
              Version {accepted.output.versionNumber} ·{" "}
              {accepted.output.retentionClass} retention
              {accepted.output.expiresAt === null
                ? ""
                : ` · expires ${accepted.output.expiresAt.toUTCString()}`}
            </p>
            <AdvertorialOutputView content={accepted.output.content} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            No attempt has cleared every gate yet. Rejected attempts remain
            above as avoidance evidence.
          </p>
        )}
      </section>

      <RunProvenancePanel
        sources={loaderData.sources}
        providerOperations={loaderData.providerOperations}
        outputs={loaderData.outputs}
      />
    </main>
  );
}

function BriefSummary({
  briefContext,
}: {
  readonly briefContext: TextDeliverableWorkflowPageData["workflow"]["briefContext"];
}) {
  if (briefContext.deliverableKind !== "advertorial") return null;
  return (
    <section className="grid gap-3" aria-labelledby="brief-heading">
      <h2 id="brief-heading" className="text-xl font-semibold">
        Committed brief
      </h2>
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <BriefFact label="Angle" value={briefContext.angle} />
        <BriefFact label="Offer" value={briefContext.offer} />
        <BriefFact label="Structure" value={briefContext.structure} />
        <BriefFact
          label="Target word count"
          value={
            briefContext.targetWordCount === undefined
              ? undefined
              : String(briefContext.targetWordCount)
          }
        />
        <BriefFactList
          label="Supporting claims"
          values={briefContext.supportingClaims}
        />
        <BriefFactList
          label="Restrictions"
          values={briefContext.restrictions}
        />
      </dl>
    </section>
  );
}

function BriefFact({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | undefined;
}) {
  if (value === undefined) return null;
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function BriefFactList({
  label,
  values,
}: {
  readonly label: string;
  readonly values: readonly string[];
}) {
  if (values.length === 0) return null;
  return (
    <div className="rounded-md border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <ul className="list-disc pl-5">
          {values.map((value) => (
            <li key={value}>{value}</li>
          ))}
        </ul>
      </dd>
    </div>
  );
}
