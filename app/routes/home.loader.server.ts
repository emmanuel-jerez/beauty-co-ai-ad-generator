import { and, count, desc, eq, isNull } from "drizzle-orm";

import { loadVisibleTemporaryOutputSummaries } from "~/features/workflows/workflow-output-visibility.server";
import type { VisibleTemporaryOutputSummary } from "~/features/workflows/workflow-output-visibility";
import { isActiveWorkflowStatus } from "~/features/workflows/workflow-center-policy";
import {
  WORKFLOW_DELIVERABLES,
  workflowRunPath,
} from "~/features/workflows/workflow-deliverables";
import { canReviewLibrary } from "~/lib/assets/library-permissions";
import { hasAccessScope } from "~/lib/auth/access-scopes";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Database } from "~/lib/db/client.server";
import { assets, generationWorkflows } from "~/lib/db/schema";
import type { WorkflowBusinessStatus } from "~/schemas/workflow";
import type { GenerationWorkflowId } from "~/schemas/generation";

import type {
  HomeDashboardData,
  HomeLoaderData,
  HomeWorkflowSummary,
} from "./home.types";

/** Home reads the same bounded recent-work window as the Workflow Center. */
export const HOME_WORKFLOW_LIMIT = 100;
export const HOME_RECENT_WORKFLOW_LIMIT = 4;

const WORKFLOW_STATUS_LABELS = {
  queued: "Queued",
  running: "Running",
  "cancel-requested": "Cancelling",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} as const satisfies Record<WorkflowBusinessStatus, string>;

interface HomeWorkflowRecord {
  readonly id: GenerationWorkflowId;
  readonly deliverableKind: keyof typeof WORKFLOW_DELIVERABLES;
  readonly status: WorkflowBusinessStatus;
  readonly createdAt: Date;
}

interface TemporaryOutputSummary {
  readonly value: number;
  readonly earliestExpiry: Date | null;
}

/**
 * Assemble Home from persisted facts that have already crossed their
 * authorization boundary. This function never receives audit metadata, so the
 * page cannot accidentally turn internal event payloads into product copy.
 */
export function assembleHomeDashboard(input: {
  readonly canCreate: boolean;
  readonly workflows: readonly HomeWorkflowRecord[];
  readonly temporaryOutputs: TemporaryOutputSummary;
  readonly awaitingLibraryReviewCount: number | null;
}): HomeDashboardData {
  const recentWorkflows: HomeWorkflowSummary[] = input.workflows
    .slice(0, HOME_RECENT_WORKFLOW_LIMIT)
    .map((workflow) => ({
      id: workflow.id,
      deliverableLabel: WORKFLOW_DELIVERABLES[workflow.deliverableKind].label,
      statusLabel: WORKFLOW_STATUS_LABELS[workflow.status],
      startedAt: workflow.createdAt.toISOString(),
      href: workflowRunPath(workflow.deliverableKind, workflow.id),
    }));

  return {
    canCreate: input.canCreate,
    canViewWorkflows: input.canCreate,
    activeWorkflowCount: input.workflows.filter((workflow) =>
      isActiveWorkflowStatus(workflow.status),
    ).length,
    failedWorkflowCount: input.workflows.filter(
      (workflow) => workflow.status === "failed",
    ).length,
    temporaryOutputCount: input.temporaryOutputs.value,
    earliestTemporaryExpiry:
      input.temporaryOutputs.earliestExpiry?.toISOString() ?? null,
    awaitingLibraryReviewCount: input.awaitingLibraryReviewCount,
    recentWorkflows,
  };
}

/**
 * Load the signed-in person's operational Home. Workflow rows are owner-scoped
 * and read only for creators. The global Library-review count is read only for
 * scopes that can act on that queue. A pure reviewer or administrator never
 * enters the creator-only query path.
 */
export async function loadHomePage(
  db: Database,
  auth: AccessAuthContext,
  now: Date = new Date(),
): Promise<HomeLoaderData> {
  const canCreate = hasAccessScope(auth.scopes, "creator");
  const canReview = canReviewLibrary(auth.scopes);
  const [workflows, awaitingLibraryReviewCount] = await Promise.all([
    canCreate ? listOwnedWorkflows(db, auth.userId) : Promise.resolve([]),
    canReview ? countAwaitingLibraryReview(db) : Promise.resolve(null),
  ]);
  const temporaryOutputs = summarizeTemporaryOutputs(
    await loadVisibleTemporaryOutputSummaries(
      db,
      workflows.map((workflow) => workflow.id),
      now,
    ),
  );

  return {
    signedInAs: auth.displayName ?? auth.email,
    scopes: auth.scopes,
    dashboard: assembleHomeDashboard({
      canCreate,
      workflows,
      temporaryOutputs,
      awaitingLibraryReviewCount,
    }),
  };
}

function listOwnedWorkflows(
  db: Database,
  userId: string,
): Promise<HomeWorkflowRecord[]> {
  return db
    .select({
      id: generationWorkflows.id,
      deliverableKind: generationWorkflows.deliverableKind,
      status: generationWorkflows.status,
      createdAt: generationWorkflows.createdAt,
    })
    .from(generationWorkflows)
    .where(eq(generationWorkflows.createdByUserId, userId))
    .orderBy(desc(generationWorkflows.createdAt), desc(generationWorkflows.id))
    .limit(HOME_WORKFLOW_LIMIT);
}

function summarizeTemporaryOutputs(
  summaries: readonly VisibleTemporaryOutputSummary[],
): TemporaryOutputSummary {
  let value = 0;
  let earliestExpiry: Date | null = null;
  for (const summary of summaries) {
    value += summary.outputCount;
    if (earliestExpiry === null || summary.earliestExpiry < earliestExpiry) {
      earliestExpiry = summary.earliestExpiry;
    }
  }
  return { value, earliestExpiry };
}

async function countAwaitingLibraryReview(db: Database): Promise<number> {
  const rows = await db
    .select({ value: count() })
    .from(assets)
    .where(
      and(
        eq(assets.processingStatus, "ready"),
        eq(assets.purpose, "library_reference"),
        eq(assets.referenceStatus, "candidate"),
        isNull(assets.deletedAt),
      ),
    );
  return rows[0]?.value ?? 0;
}
