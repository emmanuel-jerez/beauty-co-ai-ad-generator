import { Link } from "react-router";

import { WORKFLOW_DELIVERABLES } from "~/features/workflows/workflow-deliverables";
import { formatUtcDateTime } from "~/lib/format/utc-date-time";

import type {
  HomeDashboardData,
  HomeLoaderData,
  HomeWorkflowSummary,
} from "./home.types";

export function HomeHeader({ access }: { readonly access: HomeLoaderData }) {
  return (
    <header className="grid gap-3">
      <div className="grid gap-1">
        <p className="text-sm font-medium text-muted-foreground">Home</p>
        <h1 className="text-3xl font-semibold tracking-tight">
          Beauty Co. Creative Workspace
        </h1>
      </div>
      <p className="text-sm text-muted-foreground">
        Signed in as{" "}
        <span className="font-medium text-foreground">{access.signedInAs}</span>
      </p>
      <p className="max-w-2xl text-muted-foreground">
        See what needs attention, return to recent creative, or start a new
        deliverable.
      </p>
    </header>
  );
}

export function HomeAttention({
  dashboard,
}: {
  readonly dashboard: HomeDashboardData;
}) {
  const hasSignals =
    dashboard.activeWorkflowCount > 0 ||
    dashboard.failedWorkflowCount > 0 ||
    dashboard.temporaryOutputCount > 0 ||
    (dashboard.awaitingLibraryReviewCount ?? 0) > 0;

  return (
    <section className="grid gap-4" aria-labelledby="attention-heading">
      <div className="grid gap-1">
        <h2 id="attention-heading" className="text-xl font-semibold">
          Needs your attention
        </h2>
        <p className="text-sm text-muted-foreground">
          Current work and time-sensitive items from the parts of the workspace
          you can use.
        </p>
      </div>
      {hasSignals ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <WorkflowSignal
            isVisible={
              dashboard.canViewWorkflows && dashboard.activeWorkflowCount > 0
            }
            href="/workflows?status=active"
            eyebrow="In progress"
            count={dashboard.activeWorkflowCount}
            singular="active run"
            plural="active runs"
          />
          <WorkflowSignal
            isVisible={
              dashboard.canViewWorkflows && dashboard.failedWorkflowCount > 0
            }
            href="/workflows?status=failed"
            eyebrow="Check and retry"
            count={dashboard.failedWorkflowCount}
            singular="failed run"
            plural="failed runs"
          />
          <TemporaryOutputSignal dashboard={dashboard} />
          <LibraryReviewSignal dashboard={dashboard} />
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border px-5 py-6">
          <p className="font-medium">Nothing needs attention right now.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            <EmptyAttentionCopy dashboard={dashboard} />
          </p>
        </div>
      )}
    </section>
  );
}

function EmptyAttentionCopy({
  dashboard,
}: {
  readonly dashboard: HomeDashboardData;
}): string {
  if (
    dashboard.canViewWorkflows &&
    dashboard.awaitingLibraryReviewCount !== null
  ) {
    return "New runs and Library review requests will appear here when they need action.";
  }
  if (dashboard.canViewWorkflows) {
    return "New runs will appear here when they need action.";
  }
  if (dashboard.awaitingLibraryReviewCount !== null) {
    return "New Library review requests will appear here when they need action.";
  }
  return "New work will appear here when it needs action.";
}

function WorkflowSignal({
  isVisible,
  href,
  eyebrow,
  count,
  singular,
  plural,
}: {
  readonly isVisible: boolean;
  readonly href: string;
  readonly eyebrow: string;
  readonly count: number;
  readonly singular: string;
  readonly plural: string;
}) {
  if (!isVisible) return null;
  return (
    <Link
      to={href}
      className="grid cursor-pointer gap-1 rounded-lg border border-border bg-card p-4 hover:bg-muted"
    >
      <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {eyebrow}
      </span>
      <span className="text-2xl font-semibold">{count}</span>
      <span className="text-sm">{count === 1 ? singular : plural}</span>
    </Link>
  );
}

function TemporaryOutputSignal({
  dashboard,
}: {
  readonly dashboard: HomeDashboardData;
}) {
  if (
    !dashboard.canViewWorkflows ||
    dashboard.temporaryOutputCount === 0 ||
    dashboard.earliestTemporaryExpiry === null
  ) {
    return null;
  }
  return (
    <Link
      to="/workflows"
      className="grid cursor-pointer gap-1 rounded-lg border border-border bg-card p-4 hover:bg-muted"
    >
      <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Temporary output
      </span>
      <span className="text-2xl font-semibold">
        {dashboard.temporaryOutputCount}
      </span>
      <span className="text-sm">
        Earliest expiry {formatUtcDateTime(dashboard.earliestTemporaryExpiry)}
      </span>
    </Link>
  );
}

function LibraryReviewSignal({
  dashboard,
}: {
  readonly dashboard: HomeDashboardData;
}) {
  const count = dashboard.awaitingLibraryReviewCount;
  if (count === null || count === 0) return null;
  return (
    <Link
      to="/library#library-review-heading"
      className="grid cursor-pointer gap-1 rounded-lg border border-border bg-card p-4 hover:bg-muted"
    >
      <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Library review
      </span>
      <span className="text-2xl font-semibold">{count}</span>
      <span className="text-sm">
        {count === 1
          ? "reference awaiting review"
          : "references awaiting review"}
      </span>
    </Link>
  );
}

export function RecentWorkflows({
  dashboard,
}: {
  readonly dashboard: HomeDashboardData;
}) {
  if (!dashboard.canViewWorkflows || dashboard.recentWorkflows.length === 0) {
    return null;
  }
  return (
    <section className="grid gap-4" aria-labelledby="recent-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h2 id="recent-heading" className="text-xl font-semibold">
            Recent workflows
          </h2>
          <p className="text-sm text-muted-foreground">
            Return to the creative you started most recently.
          </p>
        </div>
        <Link to="/workflows" className="cursor-pointer text-sm underline">
          View all workflows
        </Link>
      </div>
      <ul className="grid gap-3 md:grid-cols-2">
        {dashboard.recentWorkflows.map((workflow) => (
          <RecentWorkflowCard key={workflow.id} workflow={workflow} />
        ))}
      </ul>
    </section>
  );
}

function RecentWorkflowCard({
  workflow,
}: {
  readonly workflow: HomeWorkflowSummary;
}) {
  return (
    <li>
      <Link
        to={workflow.href}
        className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-border bg-card p-4 hover:bg-muted"
      >
        <span className="grid gap-1">
          <span className="font-medium">{workflow.deliverableLabel}</span>
          <span className="text-xs text-muted-foreground">
            Started {formatUtcDateTime(workflow.startedAt)}
          </span>
        </span>
        <span className="rounded-md border border-border px-2 py-0.5 text-xs font-medium">
          {workflow.statusLabel}
        </span>
      </Link>
    </li>
  );
}

export function StartCreative({ isVisible }: { readonly isVisible: boolean }) {
  if (!isVisible) return null;
  return (
    <section className="grid gap-4" aria-labelledby="start-heading">
      <div className="grid gap-1">
        <h2 id="start-heading" className="text-xl font-semibold">
          Start new creative
        </h2>
        <p className="text-sm text-muted-foreground">
          Choose the deliverable you need. Each workspace guides you through its
          campaign context, brief, and references.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.values(WORKFLOW_DELIVERABLES).map((deliverable) => (
          <Link
            key={deliverable.kind}
            to={deliverable.workspacePath}
            className="cursor-pointer rounded-lg border border-border bg-card px-4 py-3 font-medium hover:bg-muted"
          >
            Generate {deliverable.label.toLowerCase()}
          </Link>
        ))}
      </div>
    </section>
  );
}

export function LibraryShortcut() {
  return (
    <section className="border-t border-border pt-6">
      <Link to="/library" className="cursor-pointer text-sm underline">
        Open the reference library
      </Link>
    </section>
  );
}
