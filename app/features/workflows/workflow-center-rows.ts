import { z } from "zod";

import { generationWorkflowIdSchema } from "~/schemas/generation";

import {
  decideWorkflowCenterRetry,
  isRetryingWorkflow,
  type WorkflowCenterRow,
} from "./workflow-center-policy";
import { parseGenerationDeliverableKind } from "./workflow-deliverables";
import type { VisibleTemporaryOutputSummary } from "./workflow-output-visibility";

/**
 * Assemble Workflow Center rows from persisted facts. Pure on purpose: the
 * server module owns the four owner-scoped queries, and this module owns every
 * decision about how their rows combine, so the combination is unit-tested
 * without a database while the queries are proven against Postgres.
 */
export interface WorkflowCenterWorkflowRecord {
  readonly id: string;
  readonly deliverableKind: string;
  readonly status: string;
  readonly failureCode: string | null;
  readonly briefContext: unknown;
  readonly createdAt: Date;
  readonly terminalAt: Date | null;
}

export interface WorkflowCenterAttemptRecord {
  readonly generationWorkflowId: string;
  readonly attemptNumber: number;
  readonly status: string;
}

export interface WorkflowCenterOutputRecord {
  readonly generationWorkflowId: string;
  readonly retentionClass: string;
  readonly expiresAt: Date | null;
  readonly deletedAt: Date | null;
}

export interface WorkflowCenterSourceRecord {
  readonly generationWorkflowId: string;
  readonly kind: string;
}

/** One `generation.workflow.retried` fact: the fresh run and its origin. */
export interface WorkflowCenterLineageRecord {
  readonly workflowId: string;
  readonly retriedFromWorkflowId: string;
}

export interface WorkflowCenterRowInput {
  readonly workflows: readonly WorkflowCenterWorkflowRecord[];
  readonly attempts: readonly WorkflowCenterAttemptRecord[];
  readonly outputs: readonly WorkflowCenterOutputRecord[];
  readonly temporaryOutputs: readonly VisibleTemporaryOutputSummary[];
  readonly sources: readonly WorkflowCenterSourceRecord[];
  readonly lineage: readonly WorkflowCenterLineageRecord[];
}

/** The action both feature retry modules record, and the metadata it carries. */
export const WORKFLOW_RETRIED_AUDIT_ACTION = "generation.workflow.retried";

const retryLineageMetadataSchema = z
  .object({ retriedFromWorkflowId: generationWorkflowIdSchema })
  .loose();

/**
 * Read retry lineage out of audit rows. The frozen Phase 3 schema has no
 * parent-workflow column (DISC-P3-17), so the append-only audit record is the
 * durable link. A row whose metadata does not carry the origin is ignored
 * rather than guessed at.
 */
export function readRetryLineage(
  events: readonly {
    readonly targetId: string | null;
    readonly metadata: unknown;
  }[],
): WorkflowCenterLineageRecord[] {
  const lineage: WorkflowCenterLineageRecord[] = [];
  for (const event of events) {
    const workflowId = generationWorkflowIdSchema.safeParse(event.targetId);
    const metadata = retryLineageMetadataSchema.safeParse(event.metadata);
    if (!workflowId.success || !metadata.success) continue;
    lineage.push({
      workflowId: workflowId.data,
      retriedFromWorkflowId: metadata.data.retriedFromWorkflowId,
    });
  }
  return lineage;
}

function groupBy<Record extends { readonly generationWorkflowId: string }>(
  records: readonly Record[],
): Map<string, Record[]> {
  const grouped = new Map<string, Record[]>();
  for (const record of records) {
    const bucket = grouped.get(record.generationWorkflowId);
    if (bucket === undefined) {
      grouped.set(record.generationWorkflowId, [record]);
    } else {
      bucket.push(record);
    }
  }
  return grouped;
}

function latestAttemptStatus(
  attempts: readonly WorkflowCenterAttemptRecord[],
): string | null {
  let latest: WorkflowCenterAttemptRecord | undefined;
  for (const attempt of attempts) {
    if (latest === undefined || attempt.attemptNumber > latest.attemptNumber) {
      latest = attempt;
    }
  }
  return latest?.status ?? null;
}

/**
 * Combine the owner's workflows with their attempts, versions, sources, and
 * retry lineage. Rows keep the order the workflows arrived in (newest first).
 * A workflow whose persisted kind is outside the shared vocabulary is left out
 * rather than rendered under a made-up label; the CHECK constraint makes that
 * unreachable in practice.
 */
export function assembleWorkflowCenterRows(
  input: WorkflowCenterRowInput,
): WorkflowCenterRow[] {
  const attemptsByWorkflow = groupBy(input.attempts);
  const outputsByWorkflow = groupBy(input.outputs);
  const sourcesByWorkflow = groupBy(input.sources);
  const temporaryOutputByWorkflow = new Map(
    input.temporaryOutputs.map((summary) => [
      summary.generationWorkflowId,
      summary,
    ]),
  );
  const statusById = new Map(
    input.workflows.map((workflow) => [workflow.id, workflow.status]),
  );
  const retriedFrom = new Map<string, string>();
  const retriedBy = new Map<string, string[]>();
  for (const link of input.lineage) {
    retriedFrom.set(link.workflowId, link.retriedFromWorkflowId);
    const successors = retriedBy.get(link.retriedFromWorkflowId);
    if (successors === undefined) {
      retriedBy.set(link.retriedFromWorkflowId, [link.workflowId]);
    } else {
      successors.push(link.workflowId);
    }
  }

  const rows: WorkflowCenterRow[] = [];
  for (const workflow of input.workflows) {
    const kind = parseGenerationDeliverableKind(workflow.deliverableKind);
    if (kind === undefined) continue;
    const attempts = attemptsByWorkflow.get(workflow.id) ?? [];
    const outputs = outputsByWorkflow.get(workflow.id) ?? [];
    const sources = sourcesByWorkflow.get(workflow.id) ?? [];
    const successors = orderedSuccessors(
      retriedBy.get(workflow.id) ?? [],
      input.workflows,
    );
    rows.push({
      id: workflow.id,
      deliverableKind: kind,
      status: workflow.status,
      failureCode: workflow.failureCode,
      createdAt: workflow.createdAt,
      terminalAt: workflow.terminalAt,
      attemptCount: attempts.length,
      acceptedAttemptCount: attempts.filter(
        (attempt) => attempt.status === "accepted",
      ).length,
      latestAttemptStatus: latestAttemptStatus(attempts),
      versionCount: outputs.length,
      sourceCount: sources.length,
      temporaryUntil:
        temporaryOutputByWorkflow.get(workflow.id)?.earliestExpiry ?? null,
      retriedFromWorkflowId: retriedFrom.get(workflow.id) ?? null,
      retriedByWorkflowIds: successors,
      retrying: isRetryingWorkflow(
        workflow.status,
        successors.flatMap((id) => {
          const status = statusById.get(id);
          return status === undefined ? [] : [status];
        }),
      ),
      retry: decideWorkflowCenterRetry(kind, workflow, sources),
    });
  }
  return rows;
}

/**
 * Successors oldest first by their own creation time, so "retried by" reads
 * as a history. A successor outside the loaded window keeps its place at the
 * end: its link still lands on the authorized run page.
 */
function orderedSuccessors(
  successorIds: readonly string[],
  workflows: readonly WorkflowCenterWorkflowRecord[],
): string[] {
  const createdAt = new Map(
    workflows.map((workflow) => [workflow.id, workflow.createdAt.getTime()]),
  );
  return [...successorIds].sort(
    (left, right) =>
      (createdAt.get(left) ?? Number.POSITIVE_INFINITY) -
      (createdAt.get(right) ?? Number.POSITIVE_INFINITY),
  );
}
