import { and, count, eq, gt, inArray, isNull, min } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import {
  generationAttempts,
  generationOutputs,
  generationWorkflows,
} from "~/lib/db/schema";
import type { GenerationWorkflowId } from "~/schemas/generation";

import type { VisibleTemporaryOutputSummary } from "./workflow-output-visibility";

/**
 * Load the one shared definition of temporary output a user can still open:
 * it belongs to a completed workflow and accepted attempt, remains undeleted,
 * and has not reached its expiry. Callers must supply workflow IDs that have
 * already crossed their own authorization boundary.
 */
export async function loadVisibleTemporaryOutputSummaries(
  db: Database,
  workflowIds: readonly GenerationWorkflowId[],
  now: Date,
): Promise<VisibleTemporaryOutputSummary[]> {
  if (workflowIds.length === 0) return [];

  const rows = await db
    .select({
      generationWorkflowId: generationOutputs.generationWorkflowId,
      outputCount: count(),
      earliestExpiry: min(generationOutputs.expiresAt),
    })
    .from(generationOutputs)
    .innerJoin(
      generationAttempts,
      and(
        eq(generationOutputs.generationAttemptId, generationAttempts.id),
        eq(
          generationOutputs.generationWorkflowId,
          generationAttempts.generationWorkflowId,
        ),
      ),
    )
    .innerJoin(
      generationWorkflows,
      eq(generationOutputs.generationWorkflowId, generationWorkflows.id),
    )
    .where(
      and(
        inArray(generationOutputs.generationWorkflowId, workflowIds),
        eq(generationWorkflows.status, "completed"),
        eq(generationAttempts.status, "accepted"),
        eq(generationOutputs.retentionClass, "temporary"),
        isNull(generationOutputs.deletedAt),
        gt(generationOutputs.expiresAt, now),
      ),
    )
    .groupBy(generationOutputs.generationWorkflowId);

  return rows.map((row) => {
    if (row.earliestExpiry === null) {
      throw new Error(
        "visible temporary output summary requires a future expiry",
      );
    }
    return {
      generationWorkflowId: row.generationWorkflowId,
      outputCount: row.outputCount,
      earliestExpiry: row.earliestExpiry,
    };
  });
}
