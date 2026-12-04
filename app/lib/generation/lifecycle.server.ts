import { and, eq, inArray, isNull } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import {
  generationAttempts,
  generationProviderOperations,
  generationWorkflows,
} from "~/lib/db/schema";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import { enqueueOutboxEvent } from "~/lib/outbox/outbox.server";
import type { OutboxTerminalFailureProjection } from "~/lib/outbox/outbox.server";
import {
  decideWorkflowLaunchTransition,
  type WorkflowLaunchEvent,
  type WorkflowLaunchTransition,
} from "~/lib/workflows/workflow-lifecycle";
import {
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  generationCancellationRequestedPayloadSchema,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import {
  workflowLaunchStateSchema,
  type WorkflowExecutionBinding,
  type WorkflowLaunchState,
} from "~/schemas/workflow";

export const GENERATION_LAUNCH_DELIVERY_FAILURE_CODE =
  "generation_launch_delivery_failed";
export const GENERATION_CANCELLATION_DELIVERY_FAILURE_CODE =
  "generation_cancellation_delivery_failed";

export interface ApplyGenerationLaunchEventInput {
  readonly workflowId: GenerationWorkflowId;
  readonly event: WorkflowLaunchEvent;
  readonly failureCode?: string;
  readonly cancellationActorUserId?: string;
  readonly now: Date;
}

export async function applyGenerationLaunchEvent(
  db: Database,
  input: ApplyGenerationLaunchEventInput,
): Promise<WorkflowLaunchTransition> {
  return db.transaction((tx) =>
    applyGenerationLaunchEventInTransaction(tx, input),
  );
}

export async function applyGenerationLaunchEventInTransaction(
  tx: DatabaseTransaction,
  input: ApplyGenerationLaunchEventInput,
): Promise<WorkflowLaunchTransition> {
  const rows = await tx
    .select({
      status: generationWorkflows.status,
      executionBindingKind: generationWorkflows.executionBindingKind,
      sdkRunId: generationWorkflows.sdkRunId,
      cancelRequestedAt: generationWorkflows.cancelRequestedAt,
      cancelRequestedByUserId: generationWorkflows.cancelRequestedByUserId,
    })
    .from(generationWorkflows)
    .where(eq(generationWorkflows.id, input.workflowId))
    .limit(1)
    .for("update");
  const row = rows[0];
  if (row === undefined) {
    throw new GenerationLifecycleError(
      "workflow_not_found",
      "The generation workflow does not exist.",
    );
  }
  const state = stateOf(row);
  const transition = decideWorkflowLaunchTransition(state, input.event);
  if (sameState(state, transition.nextState)) return transition;

  const next = transition.nextState;
  const execution = next.execution;
  const terminal =
    next.status === "completed" ||
    next.status === "failed" ||
    next.status === "cancelled";
  const cancellation =
    next.status === "cancel-requested" || next.status === "cancelled";
  const updated = await tx
    .update(generationWorkflows)
    .set({
      status: next.status,
      executionBindingKind: execution.kind,
      sdkRunId: sdkRunIdOf(execution),
      cancelRequestedAt: cancellation
        ? (row.cancelRequestedAt ?? input.now)
        : null,
      cancelRequestedByUserId: cancellation
        ? (row.cancelRequestedByUserId ?? input.cancellationActorUserId ?? null)
        : null,
      failureCode:
        next.status === "failed"
          ? safeFailureCode(input.failureCode ?? "generation_failed")
          : null,
      terminalAt: terminal ? input.now : null,
    })
    .where(
      and(
        eq(generationWorkflows.id, input.workflowId),
        eq(generationWorkflows.status, row.status),
        eq(generationWorkflows.executionBindingKind, row.executionBindingKind),
        row.sdkRunId === null
          ? isNull(generationWorkflows.sdkRunId)
          : eq(generationWorkflows.sdkRunId, row.sdkRunId),
      ),
    )
    .returning({ id: generationWorkflows.id });
  if (updated.length !== 1) {
    throw new GenerationLifecycleError(
      "concurrent_transition",
      "The generation workflow changed during its lifecycle transition.",
    );
  }
  if (next.status === "failed" || next.status === "cancelled") {
    await reconcileTerminalExecutionChildren(tx, {
      workflowId: input.workflowId,
      failureCode:
        next.status === "failed"
          ? safeFailureCode(input.failureCode ?? "generation_failed")
          : "generation_cancelled",
    });
  }
  await recordAuditEvent(tx, {
    actor:
      input.cancellationActorUserId === undefined
        ? { kind: "system" }
        : { kind: "user", userId: input.cancellationActorUserId },
    action: `generation.workflow.${actionSuffix(next.status)}`,
    targetType: "generation_workflow",
    targetId: input.workflowId,
    metadata: {
      transitionKind: transition.kind,
      from: state.status,
      to: next.status,
    },
  });
  return transition;
}

/** Parent failure/cancellation is the durable reconciliation boundary for
 * child progress that can otherwise be stranded between Workflow chunks. */
async function reconcileTerminalExecutionChildren(
  tx: DatabaseTransaction,
  input: {
    readonly workflowId: GenerationWorkflowId;
    readonly failureCode: string;
  },
): Promise<void> {
  await tx
    .update(generationAttempts)
    .set({ status: "failed", errorCode: input.failureCode })
    .where(
      and(
        eq(generationAttempts.generationWorkflowId, input.workflowId),
        inArray(generationAttempts.status, [
          "proposed",
          "reserved",
          "generating",
          "evaluating",
        ]),
      ),
    );
  await tx
    .update(generationProviderOperations)
    .set({
      status: "failed",
      providerResponseId: null,
      usage: null,
      result: null,
      lastErrorCode: input.failureCode,
    })
    .where(
      and(
        eq(generationProviderOperations.generationWorkflowId, input.workflowId),
        eq(generationProviderOperations.status, "pending"),
      ),
    );
}

/** Commit the cancellation state and the retryable SDK reconciliation atomically. */
export async function requestGenerationCancellation(
  db: Database,
  input: {
    readonly workflowId: GenerationWorkflowId;
    readonly cancellationActorUserId: string;
    readonly now: Date;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const transition = await applyGenerationLaunchEventInTransaction(tx, {
      ...input,
      event: { type: "request-cancellation" },
    });
    if (transition.nextState.status !== "cancel-requested") return;
    await enqueueOutboxEvent(tx, {
      eventType: GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
      idempotencyKey: outboxIdempotencyKey({
        eventType: GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
        parts: [input.workflowId],
      }),
      payload: { workflowId: input.workflowId },
    });
  });
}

export async function projectGenerationLaunchTerminalFailure(
  tx: DatabaseTransaction,
  input: OutboxTerminalFailureProjection,
): Promise<void> {
  if (input.event.eventType === GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE) {
    const payload = generationCancellationRequestedPayloadSchema.safeParse(
      input.event.payload,
    );
    if (!payload.success) return;
    await applyGenerationLaunchEventInTransaction(tx, {
      workflowId: payload.data.workflowId,
      event: { type: "fail-cancellation-delivery" },
      failureCode: GENERATION_CANCELLATION_DELIVERY_FAILURE_CODE,
      now: input.now,
    });
    return;
  }
  if (input.event.eventType !== GENERATION_RUN_REQUESTED_EVENT_TYPE) return;
  const rows = await tx
    .select({ id: generationWorkflows.id })
    .from(generationWorkflows)
    .where(eq(generationWorkflows.launchOutboxEventId, input.event.id))
    .limit(1);
  const workflow = rows[0];
  if (workflow === undefined) return;
  await applyGenerationLaunchEventInTransaction(tx, {
    workflowId: workflow.id,
    event: { type: "fail-launch-delivery" },
    failureCode: GENERATION_LAUNCH_DELIVERY_FAILURE_CODE,
    now: input.now,
  });
}

function stateOf(row: {
  readonly status: string;
  readonly executionBindingKind: string;
  readonly sdkRunId: string | null;
}): WorkflowLaunchState {
  return workflowLaunchStateSchema.parse({
    status: row.status,
    execution:
      row.executionBindingKind === "unassigned"
        ? { kind: "unassigned" }
        : {
            kind: row.executionBindingKind,
            sdkRunId: row.sdkRunId,
          },
  });
}

function sdkRunIdOf(execution: WorkflowExecutionBinding): string | null {
  return execution.kind === "unassigned" ? null : execution.sdkRunId;
}

function sameState(
  left: WorkflowLaunchState,
  right: WorkflowLaunchState,
): boolean {
  return (
    left.status === right.status &&
    left.execution.kind === right.execution.kind &&
    sdkRunIdOf(left.execution) === sdkRunIdOf(right.execution)
  );
}

function actionSuffix(status: WorkflowLaunchState["status"]): string {
  return status.replace("-", "_");
}

function safeFailureCode(value: string): string {
  return /^[a-z][a-z0-9_]*$/u.test(value) ? value : "generation_failed";
}

export class GenerationLifecycleError extends Error {
  readonly code: "workflow_not_found" | "concurrent_transition";

  constructor(
    code: "workflow_not_found" | "concurrent_transition",
    message: string,
  ) {
    super(message);
    this.name = "GenerationLifecycleError";
    this.code = code;
  }
}
