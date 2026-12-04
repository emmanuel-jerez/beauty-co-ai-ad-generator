import { isDeepStrictEqual } from "node:util";

import { and, eq } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import { generationProviderOperations } from "~/lib/db/schema";
import type {
  GenerationAttemptId,
  GenerationProviderOperationKind,
  GenerationProviderOperationResult,
  GenerationUsage,
  GenerationWorkflowId,
} from "~/schemas/generation";
import {
  generationProviderOperationResultSchema,
  generationUsageSchema,
} from "~/schemas/generation";
import type { Sha256Checksum } from "~/schemas/asset";
import type { ModelRouteVersionId } from "~/schemas/generation-config";
import type { WorkflowStepOperationId } from "~/schemas/workflow";

export interface ProviderOperationIdentity {
  readonly workflowId: GenerationWorkflowId;
  readonly attemptId: GenerationAttemptId | null;
  readonly operationId: WorkflowStepOperationId;
  readonly kind: GenerationProviderOperationKind;
  readonly modelRouteVersionId: ModelRouteVersionId;
  readonly executionAuthorityHash: Sha256Checksum;
}

export type ProviderOperationStart =
  | { readonly status: "pending" }
  | {
      readonly status: "succeeded";
      readonly providerResponseId: string;
      readonly usage: GenerationUsage;
      readonly result: GenerationProviderOperationResult;
    };

/** Persist and reconcile the app-owned operation identity before provider I/O. */
export async function beginProviderOperation(
  db: Database,
  input: ProviderOperationIdentity,
): Promise<ProviderOperationStart> {
  const inserted = await db
    .insert(generationProviderOperations)
    .values({
      generationWorkflowId: input.workflowId,
      generationAttemptId: input.attemptId,
      operationId: input.operationId,
      kind: input.kind,
      modelRouteVersionId: input.modelRouteVersionId,
      executionAuthorityHash: input.executionAuthorityHash,
    })
    .onConflictDoNothing({
      target: generationProviderOperations.operationId,
    })
    .returning({ id: generationProviderOperations.id });
  if (inserted.length === 1) return { status: "pending" };

  const rows = await db
    .select({
      workflowId: generationProviderOperations.generationWorkflowId,
      attemptId: generationProviderOperations.generationAttemptId,
      kind: generationProviderOperations.kind,
      modelRouteVersionId: generationProviderOperations.modelRouteVersionId,
      executionAuthorityHash:
        generationProviderOperations.executionAuthorityHash,
      status: generationProviderOperations.status,
      providerResponseId: generationProviderOperations.providerResponseId,
      usage: generationProviderOperations.usage,
      result: generationProviderOperations.result,
    })
    .from(generationProviderOperations)
    .where(eq(generationProviderOperations.operationId, input.operationId))
    .limit(1);
  const row = rows[0];
  if (
    row === undefined ||
    row.workflowId !== input.workflowId ||
    row.attemptId !== input.attemptId ||
    row.kind !== input.kind ||
    row.modelRouteVersionId !== input.modelRouteVersionId ||
    row.executionAuthorityHash !== input.executionAuthorityHash ||
    row.status === "failed"
  ) {
    throw new ProviderOperationConflictError();
  }
  if (row.status === "pending") return { status: "pending" };
  const usage = generationUsageSchema.safeParse(row.usage);
  const result = generationProviderOperationResultSchema.safeParse(row.result);
  if (row.providerResponseId === null || !usage.success || !result.success) {
    throw new ProviderOperationConflictError();
  }
  return {
    status: "succeeded",
    providerResponseId: row.providerResponseId,
    usage: usage.data,
    result: result.data,
  };
}

export async function completeProviderOperation(
  db: Database,
  input: ProviderOperationIdentity & {
    readonly providerResponseId: string;
    readonly usage: GenerationUsage;
    readonly result: GenerationProviderOperationResult;
  },
): Promise<void> {
  const rows = await db
    .update(generationProviderOperations)
    .set({
      status: "succeeded",
      providerResponseId: input.providerResponseId,
      usage: input.usage,
      result: input.result,
      lastErrorCode: null,
    })
    .where(
      and(
        eq(generationProviderOperations.operationId, input.operationId),
        eq(generationProviderOperations.generationWorkflowId, input.workflowId),
        eq(generationProviderOperations.kind, input.kind),
        eq(
          generationProviderOperations.modelRouteVersionId,
          input.modelRouteVersionId,
        ),
        eq(
          generationProviderOperations.executionAuthorityHash,
          input.executionAuthorityHash,
        ),
        eq(generationProviderOperations.status, "pending"),
      ),
    )
    .returning({ id: generationProviderOperations.id });
  if (rows.length === 1) return;
  const existingRows = await db
    .select({
      status: generationProviderOperations.status,
      providerResponseId: generationProviderOperations.providerResponseId,
      usage: generationProviderOperations.usage,
      result: generationProviderOperations.result,
    })
    .from(generationProviderOperations)
    .where(eq(generationProviderOperations.operationId, input.operationId))
    .limit(1);
  const existing = existingRows[0];
  if (
    existing?.status !== "succeeded" ||
    existing.providerResponseId !== input.providerResponseId ||
    !isDeepStrictEqual(existing.usage, input.usage) ||
    !isDeepStrictEqual(existing.result, input.result)
  ) {
    throw new ProviderOperationConflictError();
  }
}

export async function failProviderOperation(
  db: Database,
  input: ProviderOperationIdentity & { readonly errorCode: string },
): Promise<void> {
  const errorCode = /^[a-z][a-z0-9_]*$/u.test(input.errorCode)
    ? input.errorCode
    : "provider_failed";
  const rows = await db
    .update(generationProviderOperations)
    .set({
      status: "failed",
      providerResponseId: null,
      usage: null,
      result: null,
      lastErrorCode: errorCode,
    })
    .where(
      and(
        eq(generationProviderOperations.operationId, input.operationId),
        eq(
          generationProviderOperations.executionAuthorityHash,
          input.executionAuthorityHash,
        ),
        eq(generationProviderOperations.status, "pending"),
      ),
    )
    .returning({ id: generationProviderOperations.id });
  if (rows.length !== 1) throw new ProviderOperationConflictError();
}

export class ProviderOperationConflictError extends Error {
  constructor() {
    super("The provider operation replay conflicts with persisted provenance.");
    this.name = "ProviderOperationConflictError";
  }
}
