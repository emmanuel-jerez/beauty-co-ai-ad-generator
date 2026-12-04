import { Link } from "react-router";

import { AttemptTimeline } from "~/features/text-deliverables/components/AttemptTimeline/AttemptTimeline";
import { RunLifecyclePanel } from "~/features/text-deliverables/components/RunLifecyclePanel/RunLifecyclePanel";
import { RunProvenancePanel } from "~/features/text-deliverables/components/RunProvenancePanel/RunProvenancePanel";
import {
  acceptedOutputOf,
  useActiveRunRevalidation,
} from "~/features/text-deliverables/run-page";

import { AD_DELIVERABLES } from "../../ad-deliverable-copy";
import type { AdWorkflowPageData } from "../../ad-workflow-route.server";
import { AdBriefSummary } from "../AdBriefSummary/AdBriefSummary";
import { AdOutputGallery } from "../AdOutputGallery/AdOutputGallery";
import type { AdWorkflowPageProps } from "./AdWorkflowPage.types";

/**
 * The run page both ad deliverables share: durable lifecycle state and owner
 * actions, the committed brief, attempt lineage with rejected attempts kept
 * as avoidance evidence, the accepted version as a gallery of real copy and
 * private images, and safe provenance. Everything renders from the durable
 * read model, so a refresh, a second tab, or a terminated request shows the
 * same truth the polling does.
 */
export function AdWorkflowPage({
  kind,
  loaderData,
  actionData,
}: AdWorkflowPageProps) {
  const descriptor = AD_DELIVERABLES[kind];
  const lowerLabel = descriptor.label.toLowerCase();
  useActiveRunRevalidation(loaderData.workflow.status);
  const accepted = acceptedOutputOf(loaderData);
  const briefContext = loaderData.workflow.briefContext;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 py-12">
      <header className="grid gap-2">
        <Link className="w-fit text-sm underline" to={descriptor.path}>
          Back to {lowerLabel} requests
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          {descriptor.label} run
        </h1>
        <RunLifecyclePanel
          workflow={loaderData.workflow}
          retry={loaderData.retry}
          actionData={actionData}
        />
      </header>

      {briefContext.deliverableKind === kind ? (
        <AdBriefSummary briefContext={briefContext} />
      ) : null}

      <section className="grid gap-3" aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="text-xl font-semibold">
          Durable progress
        </h2>
        <AttemptTimeline attempts={loaderData.attempts} />
      </section>

      <section className="grid gap-3" aria-labelledby="output-heading">
        <h2 id="output-heading" className="text-xl font-semibold">
          Accepted {lowerLabel}
        </h2>
        <AcceptedOutput
          kind={kind}
          loaderData={loaderData}
          accepted={accepted}
        />
      </section>

      <RunProvenancePanel
        sources={loaderData.sources}
        providerOperations={loaderData.providerOperations}
        outputs={loaderData.outputs}
      />
    </main>
  );
}

function AcceptedOutput({
  kind,
  loaderData,
  accepted,
}: {
  readonly kind: AdWorkflowPageProps["kind"];
  readonly loaderData: AdWorkflowPageData;
  readonly accepted: ReturnType<
    typeof acceptedOutputOf<
      AdWorkflowPageData["attempts"][number],
      AdWorkflowPageData["outputs"][number]
    >
  >;
}) {
  const briefContext = loaderData.workflow.briefContext;
  if (
    accepted === undefined ||
    accepted.output.content.deliverableKind !== kind ||
    briefContext.deliverableKind !== kind
  ) {
    return (
      <p className="text-sm text-muted-foreground">
        No attempt has cleared every gate yet. Rejected attempts remain above as
        avoidance evidence, and their images stay private and unpublished.
      </p>
    );
  }
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Version {accepted.output.versionNumber} ·{" "}
        {accepted.output.retentionClass} retention
        {accepted.output.expiresAt === null
          ? ""
          : ` · expires ${accepted.output.expiresAt.toUTCString()}`}
      </p>
      <AdOutputGallery
        brief={briefContext}
        outputId={accepted.output.id}
        content={accepted.output.content}
        files={loaderData.files}
      />
    </>
  );
}
