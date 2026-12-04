import { getWorkflowMetadata } from "workflow";

import {
  authorizeBackgroundContinuation,
  BackgroundAuthorizationDeniedError,
} from "../app/lib/workflows/background-authorization.server";
import { getDatabase } from "../app/lib/db/client.server";
import { applyGenerationLaunchEvent } from "../app/lib/generation/lifecycle.server";
import { runGenerationKernel } from "../app/lib/generation/kernel.server";
import { createBlobGateway } from "../app/lib/storage/blob.server";
import { getBlobOidcCredentials } from "../app/lib/storage/storage-env.server";
import { getExactCopyKeyResolver } from "../app/lib/generation/generation-env.server";
import { createGenerationOperationBoundary } from "../app/lib/generation/operation-boundary.server";
import { cancelDurableWorkflow } from "../app/lib/workflows/workflow-sdk.server";
import { logicalWorkflowLaunchId } from "../app/lib/workflows/workflow-identity";
import type { GenerationWorkflowId } from "../app/schemas/generation";
import type { ClerkContinuationIdentity } from "../app/schemas/clerk-identity";
import type { OutboxEventId } from "../app/schemas/outbox";

export interface GenerationWorkflowInput {
  readonly workflowId: GenerationWorkflowId;
  readonly launchEventId: OutboxEventId;
  readonly continuation: ClerkContinuationIdentity;
}

export interface GenerationWorkflowResult {
  readonly status: "completed" | "failed" | "suppressed";
  readonly failureCode?: string;
  readonly outputId?: string;
}

export async function generationWorkflow(
  input: GenerationWorkflowInput,
): Promise<GenerationWorkflowResult> {
  "use workflow";

  const { workflowRunId } = getWorkflowMetadata();
  try {
    while (true) {
      const result = await executeOwnedGenerationChunk(input, workflowRunId);
      if (result.status === "continue") continue;
      if (result.status === "suppressed") return { status: "suppressed" };
      if (result.status === "failed") {
        return finalizeGenerationTerminal(
          input,
          workflowRunId,
          "failed",
          result.failureCode,
        );
      }
      const terminalAuthorized = await authorizeGenerationCompletion(input);
      return finalizeGenerationTerminal(
        input,
        workflowRunId,
        terminalAuthorized ? "completed" : "failed",
        terminalAuthorized ? undefined : "authorization_denied",
        terminalAuthorized ? result.outputId : undefined,
      );
    }
  } catch {
    return finalizeGenerationTerminal(
      input,
      workflowRunId,
      "failed",
      "generation_retry_exhausted",
    );
  }
}

/** Every chunk reacquires the physical execution lease before external work. */
async function executeOwnedGenerationChunk(
  input: GenerationWorkflowInput,
  sdkRunId: string,
): Promise<{
  readonly status: "continue" | "completed" | "failed" | "suppressed";
  readonly failureCode?: string;
  readonly outputId?: string;
}> {
  "use step";

  const transition = await applyGenerationLaunchEvent(getDatabase(), {
    workflowId: input.workflowId,
    event: { type: "claim-execution", sdkRunId },
    now: new Date(),
  });
  await cancelOtherRuns(transition.cancelSdkRunIdsAfterCommit, sdkRunId);
  if (
    transition.kind !== "claim-execution" &&
    transition.kind !== "resume-owner"
  ) {
    return { status: "suppressed" };
  }

  try {
    await authorizeBackgroundContinuation({
      subject: input.continuation,
      requiredScope: "creator",
    });
  } catch (error: unknown) {
    if (error instanceof BackgroundAuthorizationDeniedError) {
      return { status: "failed", failureCode: "authorization_denied" };
    }
    throw error;
  }
  return runGenerationKernel({
    db: getDatabase(),
    blob: createBlobGateway(getBlobOidcCredentials()),
    exactCopyKeys: getExactCopyKeyResolver(),
    workflowId: input.workflowId,
    launchId: logicalWorkflowLaunchId(input.launchEventId),
    now: new Date(),
    operationBoundary: createGenerationOperationBoundary(),
    maximumProviderOperations: 1,
  });
}

/** Only successful publication requires a fresh entitlement decision. Every
 * failure is system-authored cleanup for the physical run that owns it. */
async function authorizeGenerationCompletion(
  input: GenerationWorkflowInput,
): Promise<boolean> {
  "use step";

  try {
    await authorizeBackgroundContinuation({
      subject: input.continuation,
      requiredScope: "creator",
    });
    return true;
  } catch (error: unknown) {
    if (error instanceof BackgroundAuthorizationDeniedError) return false;
    throw error;
  }
}

/** Claim-or-resume and terminalize in one retryable, authorization-independent
 * lifecycle step. This is the recovery boundary even when an earlier claim or
 * entitlement step exhausted its retries. */
async function finalizeGenerationTerminal(
  input: GenerationWorkflowInput,
  sdkRunId: string,
  status: "completed" | "failed",
  failureCode?: string,
  outputId?: string,
): Promise<GenerationWorkflowResult> {
  "use step";

  const claim = await applyGenerationLaunchEvent(getDatabase(), {
    workflowId: input.workflowId,
    event: { type: "claim-execution", sdkRunId },
    now: new Date(),
  });
  await cancelOtherRuns(claim.cancelSdkRunIdsAfterCommit, sdkRunId);
  if (claim.kind !== "claim-execution" && claim.kind !== "resume-owner") {
    return { status: "suppressed" };
  }
  const transition = await applyGenerationLaunchEvent(getDatabase(), {
    workflowId: input.workflowId,
    event:
      status === "completed"
        ? { type: "complete-successfully", sdkRunId }
        : { type: "fail-execution", sdkRunId },
    ...(failureCode === undefined ? {} : { failureCode }),
    now: new Date(),
  });
  await cancelOtherRuns(transition.cancelSdkRunIdsAfterCommit, sdkRunId);
  return status === "completed"
    ? { status: "completed", ...(outputId === undefined ? {} : { outputId }) }
    : {
        status: "failed",
        failureCode: failureCode ?? "generation_failed",
      };
}

async function cancelOtherRuns(
  runIds: readonly string[],
  currentRunId: string,
): Promise<void> {
  await Promise.all(
    runIds
      .filter((runId) => runId !== currentRunId)
      .map((runId) => cancelDurableWorkflow(runId)),
  );
}
