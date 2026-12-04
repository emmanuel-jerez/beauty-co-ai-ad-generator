import { Link, useActionData, useLoaderData } from "react-router";
import type {
  ActionFunctionArgs,
  HeadersArgs,
  LoaderFunctionArgs,
  UNSAFE_DataWithResponseInit as DataWithResponseInit,
} from "react-router";

import { CreatorBriefOutputView } from "~/features/creator-brief/components/CreatorBriefOutputView/CreatorBriefOutputView";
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

// Registered in app/routes.ts at /creator-brief/:workflowId behind the
// protected layout; the Workflow Center deep-links here.

export function meta(): Array<{ title: string }> {
  return [{ title: "Creator-brief run · Beauty Co. Creative Workspace" }];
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
    kind: "creator_brief",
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
    kind: "creator_brief",
    workflowPathFor: (workflowId) => `/creator-brief/${workflowId}`,
  });
}

export default function CreatorBriefWorkflowPage() {
  const loaderData = useLoaderData<typeof loader>();
  const actionData = useActionData<TextDeliverableActionData>();
  useActiveRunRevalidation(loaderData.workflow.status);
  const accepted = acceptedOutputOf(loaderData);
  const briefContext = loaderData.workflow.briefContext;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="grid gap-2">
        <Link className="w-fit text-sm underline" to="/creator-brief">
          Back to creator-brief requests
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          Creator-brief run
        </h1>
        <RunLifecyclePanel
          workflow={loaderData.workflow}
          retry={loaderData.retry}
          actionData={actionData}
        />
      </header>

      <BriefSummary
        briefContext={briefContext}
        deadlineAt={loaderData.workflow.creatorBriefDeadlineAt}
      />

      <section className="grid gap-3" aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="text-xl font-semibold">
          Durable progress
        </h2>
        <AttemptTimeline attempts={loaderData.attempts} />
      </section>

      <section className="grid gap-3" aria-labelledby="output-heading">
        <h2 id="output-heading" className="text-xl font-semibold">
          Accepted creator brief
        </h2>
        {accepted !== undefined &&
        accepted.output.content.deliverableKind === "creator_brief" ? (
          <>
            <p className="text-sm text-muted-foreground">
              Version {accepted.output.versionNumber} ·{" "}
              {accepted.output.retentionClass} retention
              {accepted.output.expiresAt === null
                ? ""
                : ` · expires ${accepted.output.expiresAt.toUTCString()}`}
            </p>
            <CreatorBriefOutputView
              content={accepted.output.content}
              deadlineAt={loaderData.workflow.creatorBriefDeadlineAt}
            />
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
  deadlineAt,
}: {
  readonly briefContext: TextDeliverableWorkflowPageData["workflow"]["briefContext"];
  readonly deadlineAt: Date | null;
}) {
  if (briefContext.deliverableKind !== "creator_brief") return null;
  return (
    <section className="grid gap-3" aria-labelledby="brief-heading">
      <h2 id="brief-heading" className="text-xl font-semibold">
        Committed brief
      </h2>
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <BriefFact label="Angle" value={briefContext.angle} />
        <BriefFact label="Platform" value={briefContext.platform} />
        <BriefFact
          label="Target duration"
          value={`${String(briefContext.targetDurationSeconds)} seconds`}
        />
        <BriefFact label="Format" value={briefContext.deliverableFormat} />
        <BriefFact
          label="Deadline (workflow metadata)"
          value={deadlineAt === null ? undefined : deadlineAt.toUTCString()}
        />
        <BriefFact label="Call to action" value={briefContext.callToAction} />
        <BriefFactList
          label="Talking points"
          values={briefContext.talkingPoints}
        />
        <BriefFactList
          label="Required shots"
          values={briefContext.requiredShots}
        />
        <BriefFactList
          label="Required claims"
          values={briefContext.requiredClaims}
        />
        <BriefFactList
          label="Prohibited claims"
          values={briefContext.prohibitedClaims}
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
