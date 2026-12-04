import { asc, and, eq } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Database } from "~/lib/db/client.server";
import { generationSources, generationWorkflows } from "~/lib/db/schema";
import {
  commitGenerationRequest,
  type CommittedGenerationRequest,
} from "~/lib/generation/request.server";
import type {
  GenerationRequestSubmission,
  GenerationWorkflowId,
} from "~/schemas/generation";

import type { AdDeliverableKind } from "./ad-deliverables.types";
import {
  buildAdRetrySubmission,
  type AdRetrySourceSnapshot,
  type AdRetryWorkflowSnapshot,
} from "./ad-retry-policy";

export interface AdRetrySnapshot {
  readonly workflow: AdRetryWorkflowSnapshot;
  readonly sources: readonly AdRetrySourceSnapshot[];
}

export interface AdRetryDependencies {
  readonly loadSnapshot: () => Promise<AdRetrySnapshot>;
  readonly commit: (
    submission: GenerationRequestSubmission,
  ) => Promise<CommittedGenerationRequest>;
  readonly recordRetryLineage: (
    committed: CommittedGenerationRequest,
  ) => Promise<void>;
}

/**
 * Commit a fresh ad run from a terminal run's persisted brief and sources.
 *
 * Eligibility lives in the pure retry policy beside this file, and the commit
 * goes through the shared request boundary, which re-authorizes the actor,
 * governed context, budgets, the active quantity ceiling, and every source,
 * and enqueues the launch outbox event atomically (invariant 9). What this
 * adds is the lineage fact: an append-only audit record naming which run the
 * new one retried, since the frozen Phase 3 schema has no parent-workflow
 * column and conversational lineage is Phase 4. The original run's outputs,
 * private images, receipts, and provenance are never read for mutation here.
 */
export async function retryAdGeneration(
  db: Database,
  auth: AccessAuthContext,
  kind: AdDeliverableKind,
  workflowId: GenerationWorkflowId,
  now: Date,
): Promise<CommittedGenerationRequest> {
  return retryAdGenerationWithDependencies(kind, workflowId, {
    loadSnapshot: () => loadAdRetrySnapshot(db, auth, kind, workflowId),
    commit: (submission) => commitGenerationRequest(db, auth, submission, now),
    // Recorded after the atomic commit rather than inside it: the shared
    // boundary owns that transaction. If this write fails the retry is
    // already durable and recoverable through its own outbox event; the
    // thrown failure then surfaces instead of a redirect, without stranding
    // the run.
    recordRetryLineage: (committed) =>
      db.transaction(async (tx) => {
        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: auth.userId },
          action: "generation.workflow.retried",
          targetType: "generation_workflow",
          targetId: committed.workflowId,
          metadata: {
            deliverableKind: kind,
            retriedFromWorkflowId: workflowId,
            launchEventId: committed.launchOutboxEventId,
          },
        });
      }),
  });
}

/** The retry orchestration, injectable so its ordering and refusal behavior
 * are unit-testable; the wired seams above are proven against Postgres by the
 * TOF and BOF db suites. */
export async function retryAdGenerationWithDependencies(
  kind: AdDeliverableKind,
  workflowId: GenerationWorkflowId,
  dependencies: AdRetryDependencies,
): Promise<CommittedGenerationRequest> {
  const snapshot = await dependencies.loadSnapshot();
  if (snapshot.workflow.id !== workflowId) {
    throw new Response("Generation workflow not found.", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const submission = buildAdRetrySubmission(
    kind,
    snapshot.workflow,
    snapshot.sources,
  );
  const committed = await dependencies.commit(submission);
  await dependencies.recordRetryLineage(committed);
  return committed;
}

/**
 * The owner-scoped persisted truth a retry decision reads. Absence, another
 * owner, and another deliverable kind are all the same 404: this surface
 * reveals nothing about other users' runs or other features' paths.
 */
export async function loadAdRetrySnapshot(
  db: Database,
  auth: AccessAuthContext,
  kind: AdDeliverableKind,
  workflowId: GenerationWorkflowId,
): Promise<AdRetrySnapshot> {
  const workflowRows = await db
    .select({
      id: generationWorkflows.id,
      status: generationWorkflows.status,
      deliverableKind: generationWorkflows.deliverableKind,
      productId: generationWorkflows.productId,
      audienceId: generationWorkflows.audienceId,
      funnelId: generationWorkflows.funnelId,
      briefContext: generationWorkflows.briefContext,
    })
    .from(generationWorkflows)
    .where(
      and(
        eq(generationWorkflows.id, workflowId),
        eq(generationWorkflows.createdByUserId, auth.userId),
        eq(generationWorkflows.deliverableKind, kind),
      ),
    )
    .limit(1);
  const workflow = workflowRows[0];
  if (workflow === undefined) {
    throw new Response("Generation workflow not found.", {
      status: 404,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const sources = await db
    .select({
      kind: generationSources.kind,
      purpose: generationSources.purpose,
      selectionMethod: generationSources.selectionMethod,
      assetId: generationSources.assetId,
      pastedText: generationSources.pastedText,
    })
    .from(generationSources)
    .where(eq(generationSources.generationWorkflowId, workflowId))
    .orderBy(asc(generationSources.createdAt), asc(generationSources.id));
  return { workflow, sources };
}
