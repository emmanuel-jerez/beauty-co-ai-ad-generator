import { randomUUID } from "node:crypto";

import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type {
  AssetRetrievalProjection,
  AssetRetrievalProjectionOperation,
} from "~/lib/db/db.types";
import {
  assetImageRepresentations,
  assetRetrievalProjectionOperations,
  assetRetrievalProjections,
  assets,
} from "~/lib/db/schema";
import {
  retrievalProjectionClaimIdSchema,
  retrievalProjectionIdSchema,
  retrievalProjectionOperationIdSchema,
  type RetrievalProjectionClaimId,
  type RetrievalProjectionId,
  type RetrievalProjectionOperationId,
  type RetrievalProjectionOperationKind,
  type RetrievalProjectionStatus,
} from "~/schemas/retrieval-projection";

import { CURRENT_IMAGE_REPRESENTATION } from "./image-representation-policy";
import type {
  ClaimRetrievalProjectionResult,
  RetrievalProjectionDao,
  RetrievalProjectionOperation,
} from "./retrieval-projection.types";
import type { ImageRepresentationId } from "~/schemas/image-representation";
import type { AuditEventInput } from "~/schemas/audit";

export function createRetrievalProjectionDao(
  db: Database,
): RetrievalProjectionDao {
  return {
    async reconcileDesired(input) {
      return db.transaction(async (tx) => {
        const candidates = await tx
          .select({ representationId: assetImageRepresentations.id })
          .from(assetImageRepresentations)
          .innerJoin(assets, eq(assets.id, assetImageRepresentations.assetId))
          .where(
            and(
              currentEligibleRepresentation(),
              notExists(
                tx
                  .select({ id: assetRetrievalProjections.id })
                  .from(assetRetrievalProjections)
                  .where(
                    and(
                      eq(
                        assetRetrievalProjections.representationId,
                        assetImageRepresentations.id,
                      ),
                      eq(
                        assetRetrievalProjections.environment,
                        input.environment,
                      ),
                      eq(
                        assetRetrievalProjections.vectorStoreId,
                        input.vectorStoreId,
                      ),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(
            assetImageRepresentations.createdAt,
            assetImageRepresentations.id,
          )
          .limit(Math.max(0, Math.floor(input.limit)));

        let created = 0;
        for (const candidate of candidates) {
          const inserted = await tx
            .insert(assetRetrievalProjections)
            .values({
              id: retrievalProjectionId(),
              representationId: candidate.representationId,
              environment: input.environment,
              vectorStoreId: input.vectorStoreId,
            })
            .onConflictDoNothing({
              target: [
                assetRetrievalProjections.representationId,
                assetRetrievalProjections.environment,
                assetRetrievalProjections.vectorStoreId,
              ],
            })
            .returning({ id: assetRetrievalProjections.id });
          if (inserted.length > 0) created += 1;
        }

        const replacementProjection = alias(
          assetRetrievalProjections,
          "replacement_retrieval_projection",
        );
        const obsolete = await tx
          .select({
            id: assetRetrievalProjections.id,
            providerFileId: assetRetrievalProjections.providerFileId,
          })
          .from(assetRetrievalProjections)
          .where(
            and(
              eq(assetRetrievalProjections.environment, input.environment),
              eq(assetRetrievalProjections.desiredState, "present"),
              or(
                and(
                  ne(
                    assetRetrievalProjections.vectorStoreId,
                    input.vectorStoreId,
                  ),
                  exists(
                    tx
                      .select({ id: replacementProjection.id })
                      .from(replacementProjection)
                      .where(
                        and(
                          eq(
                            replacementProjection.representationId,
                            assetRetrievalProjections.representationId,
                          ),
                          eq(
                            replacementProjection.environment,
                            input.environment,
                          ),
                          eq(
                            replacementProjection.vectorStoreId,
                            input.vectorStoreId,
                          ),
                        ),
                      ),
                  ),
                ),
                notExists(
                  tx
                    .select({ id: assetImageRepresentations.id })
                    .from(assetImageRepresentations)
                    .innerJoin(
                      assets,
                      eq(assets.id, assetImageRepresentations.assetId),
                    )
                    .where(
                      and(
                        eq(
                          assetImageRepresentations.id,
                          assetRetrievalProjections.representationId,
                        ),
                        currentEligibleRepresentation(),
                      ),
                    ),
                ),
              ),
            ),
          )
          .for("update");

        for (const projection of obsolete) {
          await markDesiredAbsent(tx, projection.id, projection.providerFileId);
        }
        return { created, markedAbsent: obsolete.length };
      });
    },

    async requestAssetAbsent(input): Promise<RetrievalProjectionId[]> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            id: assetRetrievalProjections.id,
            providerFileId: assetRetrievalProjections.providerFileId,
          })
          .from(assetRetrievalProjections)
          .innerJoin(
            assetImageRepresentations,
            eq(
              assetImageRepresentations.id,
              assetRetrievalProjections.representationId,
            ),
          )
          .where(
            and(
              eq(assetImageRepresentations.assetId, input.assetId),
              eq(assetRetrievalProjections.environment, input.environment),
            ),
          )
          .for("update");
        for (const row of rows) {
          await markDesiredAbsent(tx, row.id, row.providerFileId);
        }
        return rows.map((row) => row.id);
      });
    },

    async listSyncCandidates(input): Promise<RetrievalProjectionId[]> {
      const rows = await db
        .select({ id: assetRetrievalProjections.id })
        .from(assetRetrievalProjections)
        .where(
          and(
            eq(assetRetrievalProjections.environment, input.environment),
            or(
              and(
                inArray(assetRetrievalProjections.status, [
                  "pending",
                  "creating_file",
                  "attaching",
                  "indexing",
                  "removing",
                ]),
                or(
                  isNull(assetRetrievalProjections.claimId),
                  lt(assetRetrievalProjections.claimedAt, input.claimedBefore),
                ),
              ),
              and(
                eq(assetRetrievalProjections.status, "failed"),
                eq(
                  assetRetrievalProjections.lastErrorCode,
                  "attempts_exhausted",
                ),
                isNotNull(assetRetrievalProjections.lastAttemptAt),
                lt(
                  assetRetrievalProjections.lastAttemptAt,
                  input.retryFailedBefore,
                ),
              ),
            ),
          ),
        )
        .orderBy(
          assetRetrievalProjections.updatedAt,
          assetRetrievalProjections.id,
        )
        .limit(Math.max(0, Math.floor(input.limit)));
      return rows.map((row) => row.id);
    },

    async claim(input): Promise<ClaimRetrievalProjectionResult> {
      return db.transaction(async (tx) => {
        const rows = await tx
          .select({
            projection: assetRetrievalProjections,
            representationId: assetImageRepresentations.id,
            assetId: assetImageRepresentations.assetId,
            sourceChecksumSha256:
              assetImageRepresentations.sourceChecksumSha256,
            representationVersion:
              assetImageRepresentations.representationVersion,
            searchableMarkdown: assetImageRepresentations.searchableMarkdown,
            assetProcessingStatus: assets.processingStatus,
            assetReferenceStatus: assets.referenceStatus,
            assetRetentionClass: assets.retentionClass,
            assetChecksumSha256: assets.checksumSha256,
            assetDeletedAt: assets.deletedAt,
            assetSupersededByAssetId: assets.supersededByAssetId,
          })
          .from(assetRetrievalProjections)
          .innerJoin(
            assetImageRepresentations,
            eq(
              assetImageRepresentations.id,
              assetRetrievalProjections.representationId,
            ),
          )
          .innerJoin(assets, eq(assets.id, assetImageRepresentations.assetId))
          .where(eq(assetRetrievalProjections.id, input.projectionId))
          .limit(1)
          .for("update");
        const row = rows[0];
        if (row === undefined) return { status: "not-found" };
        const projection = row.projection;
        if (
          projection.claimId !== null &&
          projection.claimedAt !== null &&
          projection.claimedAt >= input.claimedBefore
        ) {
          return { status: "busy" };
        }
        if (
          (projection.desiredState === "present" &&
            projection.status === "ready") ||
          (projection.desiredState === "absent" &&
            projection.status === "absent")
        ) {
          return { status: "settled" };
        }
        let desiredState = projection.desiredState;
        if (desiredState === "present" && !isEligibleProjectionRow(row)) {
          desiredState = "absent";
        }
        const retryingExhaustedEpisode =
          projection.status === "failed" &&
          projection.lastErrorCode === "attempts_exhausted" &&
          projection.lastAttemptAt !== null &&
          projection.lastAttemptAt < input.retryFailedBefore;
        const desiredStateChanged = desiredState !== projection.desiredState;
        if (
          projection.status === "failed" &&
          !retryingExhaustedEpisode &&
          !desiredStateChanged
        ) {
          return { status: "failed" };
        }

        // The counter is consecutive failed work in one recovery episode, not
        // lifetime claims. Provider progress and state transitions reset it.
        const nextAttempt: number =
          (retryingExhaustedEpisode || desiredStateChanged
            ? 0
            : projection.attemptCount) + 1;
        if (nextAttempt > input.maxAttempts) {
          await tx
            .update(assetRetrievalProjections)
            .set({
              desiredState,
              status: "failed",
              lastAttemptAt: input.attemptedAt,
              lastErrorCode: "attempts_exhausted",
              claimId: null,
              claimedAt: null,
            })
            .where(eq(assetRetrievalProjections.id, projection.id));
          return { status: "failed" };
        }

        const claimId: RetrievalProjectionClaimId =
          retrievalProjectionClaimIdSchema.parse(randomUUID());
        const status: RetrievalProjectionStatus = statusForClaim({
          desiredState,
          providerFileId: projection.providerFileId,
          providerVectorStoreFileId: projection.providerVectorStoreFileId,
        });
        await tx
          .update(assetRetrievalProjections)
          .set({
            desiredState,
            status,
            attemptCount: nextAttempt,
            lastAttemptAt: input.attemptedAt,
            lastErrorCode: null,
            claimId,
            claimedAt: input.attemptedAt,
          })
          .where(eq(assetRetrievalProjections.id, projection.id));

        return {
          status: "claimed",
          work: {
            projectionId: projection.id,
            representationId: row.representationId,
            assetId: row.assetId,
            sourceChecksumSha256: row.sourceChecksumSha256,
            representationVersion: row.representationVersion,
            searchableMarkdown: row.searchableMarkdown,
            environment: projection.environment,
            vectorStoreId: projection.vectorStoreId,
            desiredState,
            status,
            providerFileId: projection.providerFileId,
            providerVectorStoreFileId: projection.providerVectorStoreFileId,
            providerIngestionStatus: projection.providerIngestionStatus,
            attemptCount: nextAttempt,
            claimId,
          },
        };
      });
    },

    async prepareOperation(input): Promise<RetrievalProjectionOperation> {
      return db.transaction(async (tx) => {
        await requireClaim(tx, input.projectionId, input.claimId);
        const pending = await tx
          .select()
          .from(assetRetrievalProjectionOperations)
          .where(
            and(
              eq(
                assetRetrievalProjectionOperations.projectionId,
                input.projectionId,
              ),
              eq(assetRetrievalProjectionOperations.kind, input.kind),
              eq(assetRetrievalProjectionOperations.status, "pending"),
            ),
          )
          .limit(1);
        const existing = pending[0];
        if (existing !== undefined) return operationOf(existing);

        const operationId: RetrievalProjectionOperationId =
          retrievalProjectionOperationIdSchema.parse(randomUUID());
        const inserted = await tx
          .insert(assetRetrievalProjectionOperations)
          .values({
            id: operationId,
            projectionId: input.projectionId,
            kind: input.kind,
            providerFileId: input.providerFileId,
            providerVectorStoreFileId: input.providerVectorStoreFileId,
          })
          .returning();
        const operation = inserted[0];
        if (operation === undefined) {
          throw new Error(
            "The retrieval projection operation was not persisted.",
          );
        }
        return operationOf(operation);
      });
    },

    async recordFileCreated(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const operationChanged = await completeOperation(tx, {
          projectionId: input.projectionId,
          operationId: input.operationId,
          kind: "create_file",
          providerFileId: input.providerFileId,
        });
        if (!operationChanged) return false;
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({
            providerFileId: input.providerFileId,
            status: "attaching",
          })
          .where(activeClaim(input.projectionId, input.claimId))
          .returning({ id: assetRetrievalProjections.id });
        return changed.length > 0;
      });
    },

    async recordAttached(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const operationChanged = await completeOperation(tx, {
          projectionId: input.projectionId,
          operationId: input.operationId,
          kind: "attach_file",
          providerFileId: input.providerFileId,
          providerVectorStoreFileId: input.providerVectorStoreFileId,
        });
        if (!operationChanged) return false;
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({
            providerFileId: input.providerFileId,
            providerVectorStoreFileId: input.providerVectorStoreFileId,
            providerIngestionStatus: input.ingestionStatus,
            status: "indexing",
          })
          .where(activeClaim(input.projectionId, input.claimId))
          .returning({ id: assetRetrievalProjections.id });
        return changed.length > 0;
      });
    },

    async recordRepairDetached(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const operationChanged = await completeOperation(tx, {
          projectionId: input.projectionId,
          operationId: input.operationId,
          kind: "detach_file",
          providerFileId: input.providerFileId,
          providerVectorStoreFileId: input.providerVectorStoreFileId,
        });
        if (!operationChanged) return false;
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({ status: "attaching" })
          .where(
            and(
              activeClaim(input.projectionId, input.claimId),
              eq(assetRetrievalProjections.desiredState, "present"),
              eq(
                assetRetrievalProjections.providerFileId,
                input.providerFileId,
              ),
              isNull(assetRetrievalProjections.providerVectorStoreFileId),
            ),
          )
          .returning({ id: assetRetrievalProjections.id });
        return changed.length > 0;
      });
    },

    async recordReady(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({
            providerIngestionStatus: input.ingestionStatus,
            status: "ready",
            ...resetRecoveryEpisode(),
          })
          .where(
            and(
              activeClaim(input.projectionId, input.claimId),
              eq(assetRetrievalProjections.desiredState, "present"),
              isNotNull(assetRetrievalProjections.providerFileId),
              isNotNull(assetRetrievalProjections.providerVectorStoreFileId),
            ),
          )
          .returning({
            representationId: assetRetrievalProjections.representationId,
          });
        const row = changed[0];
        if (row === undefined) return false;
        await recordProjectionAudit(tx, row.representationId, {
          action: "asset.retrieval_projection.ready",
          projectionId: input.projectionId,
        });
        return true;
      });
    },

    async recordIndexing(input): Promise<boolean> {
      const changed = await db
        .update(assetRetrievalProjections)
        .set({
          providerIngestionStatus: input.ingestionStatus,
          status: "indexing",
          ...resetRecoveryEpisode(),
        })
        .where(activeClaim(input.projectionId, input.claimId))
        .returning({ id: assetRetrievalProjections.id });
      return changed.length > 0;
    },

    async recordAbsent(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        await completeCleanupOperations(tx, input);
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({
            status: "absent",
            providerFileId: null,
            providerVectorStoreFileId: null,
            providerIngestionStatus: null,
            ...resetRecoveryEpisode(),
          })
          .where(
            and(
              activeClaim(input.projectionId, input.claimId),
              eq(assetRetrievalProjections.desiredState, "absent"),
            ),
          )
          .returning({
            representationId: assetRetrievalProjections.representationId,
          });
        const row = changed[0];
        if (row === undefined) return false;
        await recordProjectionAudit(tx, row.representationId, {
          action: "asset.retrieval_projection.absent",
          projectionId: input.projectionId,
        });
        return true;
      });
    },

    async resetProviderState(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        await completeCleanupOperations(tx, input);
        const changed = await tx
          .update(assetRetrievalProjections)
          .set({
            status: input.terminal ? "failed" : "pending",
            providerFileId: null,
            providerVectorStoreFileId: null,
            providerIngestionStatus: null,
            claimId: null,
            claimedAt: null,
            lastErrorCode: input.terminal ? input.errorCode : null,
          })
          .where(
            and(
              activeClaim(input.projectionId, input.claimId),
              eq(assetRetrievalProjections.desiredState, "present"),
            ),
          )
          .returning({ id: assetRetrievalProjections.id });
        return changed.length > 0;
      });
    },

    async recordFailure(input): Promise<void> {
      await db.transaction(async (tx) => {
        if (input.operationId !== undefined) {
          await tx
            .update(assetRetrievalProjectionOperations)
            .set({ status: "failed", lastErrorCode: input.errorCode })
            .where(
              and(
                eq(assetRetrievalProjectionOperations.id, input.operationId),
                eq(
                  assetRetrievalProjectionOperations.projectionId,
                  input.projectionId,
                ),
                eq(assetRetrievalProjectionOperations.status, "pending"),
              ),
            );
        }
        const status: RetrievalProjectionStatus = input.terminal
          ? "failed"
          : "pending";
        await tx
          .update(assetRetrievalProjections)
          .set({
            status,
            lastErrorCode: input.terminal ? input.errorCode : null,
            claimId: null,
            claimedAt: null,
          })
          .where(activeClaim(input.projectionId, input.claimId));
      });
    },

    async listInventory(input) {
      const rows = await db
        .select({
          projection: assetRetrievalProjections,
          // PostgreSQL changes xmin for every row version. It is used only as
          // a short-lived CAS token here, never as durable domain or audit data.
          stateVersion: sql<string>`${assetRetrievalProjections}.xmin::text`,
          assetId: assetImageRepresentations.assetId,
          sourceChecksumSha256: assetImageRepresentations.sourceChecksumSha256,
          representationVersion:
            assetImageRepresentations.representationVersion,
        })
        .from(assetRetrievalProjections)
        .innerJoin(
          assetImageRepresentations,
          eq(
            assetImageRepresentations.id,
            assetRetrievalProjections.representationId,
          ),
        )
        .where(eq(assetRetrievalProjections.environment, input.environment));
      return rows.map(
        ({
          projection,
          stateVersion,
          assetId,
          sourceChecksumSha256,
          representationVersion,
        }) => ({
          projectionId: projection.id,
          representationId: projection.representationId,
          assetId,
          sourceChecksumSha256,
          representationVersion,
          environment: projection.environment,
          vectorStoreId: projection.vectorStoreId,
          desiredState: projection.desiredState,
          status: projection.status,
          providerFileId: projection.providerFileId,
          providerVectorStoreFileId: projection.providerVectorStoreFileId,
          stateVersion,
        }),
      );
    },

    async beginProviderRepair(input): Promise<boolean> {
      const changed = await db
        .update(assetRetrievalProjections)
        .set({
          status: "pending",
          ...(input.fileMissing ? { providerFileId: null } : {}),
          providerVectorStoreFileId: null,
          providerIngestionStatus: null,
          ...resetRecoveryEpisode(),
        })
        .where(
          and(
            eq(assetRetrievalProjections.id, input.projectionId),
            eq(assetRetrievalProjections.desiredState, "present"),
            eq(
              assetRetrievalProjections.providerFileId,
              input.expectedProviderFileId,
            ),
            input.expectedProviderVectorStoreFileId === null
              ? isNull(assetRetrievalProjections.providerVectorStoreFileId)
              : eq(
                  assetRetrievalProjections.providerVectorStoreFileId,
                  input.expectedProviderVectorStoreFileId,
                ),
            sql`${assetRetrievalProjections}.xmin::text = ${input.expectedStateVersion}`,
          ),
        )
        .returning({ id: assetRetrievalProjections.id });
      return changed.length > 0;
    },
  };
}

function currentEligibleRepresentation(): ReturnType<typeof and> {
  return and(
    eq(assets.processingStatus, "ready"),
    eq(assets.referenceStatus, "approved"),
    eq(assets.retentionClass, "permanent"),
    isNull(assets.deletedAt),
    isNull(assets.supersededByAssetId),
    isNotNull(assets.checksumSha256),
    eq(assetImageRepresentations.sourceChecksumSha256, assets.checksumSha256),
    eq(assetImageRepresentations.kind, CURRENT_IMAGE_REPRESENTATION.kind),
    eq(
      assetImageRepresentations.representationVersion,
      CURRENT_IMAGE_REPRESENTATION.representationVersion,
    ),
  );
}

interface ClaimJoinedRow {
  readonly assetProcessingStatus: string;
  readonly assetReferenceStatus: string;
  readonly assetRetentionClass: string;
  readonly assetChecksumSha256: string | null;
  readonly assetDeletedAt: Date | null;
  readonly assetSupersededByAssetId: string | null;
  readonly sourceChecksumSha256: string;
  readonly representationVersion: string;
}

function isEligibleProjectionRow(row: ClaimJoinedRow): boolean {
  return (
    row.assetProcessingStatus === "ready" &&
    row.assetReferenceStatus === "approved" &&
    row.assetRetentionClass === "permanent" &&
    row.assetDeletedAt === null &&
    row.assetSupersededByAssetId === null &&
    row.assetChecksumSha256 === row.sourceChecksumSha256 &&
    row.representationVersion ===
      CURRENT_IMAGE_REPRESENTATION.representationVersion
  );
}

function statusForClaim(input: {
  readonly desiredState: "present" | "absent";
  readonly providerFileId: string | null;
  readonly providerVectorStoreFileId: string | null;
}): RetrievalProjectionStatus {
  if (input.desiredState === "absent") return "removing";
  if (input.providerFileId === null) return "creating_file";
  if (input.providerVectorStoreFileId === null) return "attaching";
  return "indexing";
}

async function markDesiredAbsent(
  tx: DatabaseTransaction,
  projectionId: RetrievalProjectionId,
  providerFileId: string | null,
): Promise<void> {
  const providerAbsent: boolean = providerFileId === null;
  await tx
    .update(assetRetrievalProjections)
    .set({
      desiredState: "absent",
      status: providerAbsent ? "absent" : "pending",
      ...(providerAbsent
        ? {
            providerFileId: null,
            providerVectorStoreFileId: null,
            providerIngestionStatus: null,
          }
        : {}),
      ...resetRecoveryEpisode(),
    })
    .where(
      and(
        eq(assetRetrievalProjections.id, projectionId),
        eq(assetRetrievalProjections.desiredState, "present"),
      ),
    );
}

function resetRecoveryEpisode(): {
  readonly attemptCount: 0;
  readonly lastAttemptAt: null;
  readonly claimId: null;
  readonly claimedAt: null;
  readonly lastErrorCode: null;
} {
  // Only state/progress transitions and successful settlement may call this.
  // Observation loops must first win their guarded transition.
  return {
    attemptCount: 0,
    lastAttemptAt: null,
    claimId: null,
    claimedAt: null,
    lastErrorCode: null,
  };
}

async function requireClaim(
  tx: DatabaseTransaction,
  projectionId: RetrievalProjectionId,
  claimId: RetrievalProjectionClaimId,
): Promise<AssetRetrievalProjection> {
  const rows = await tx
    .select()
    .from(assetRetrievalProjections)
    .where(activeClaim(projectionId, claimId))
    .limit(1)
    .for("update");
  const row = rows[0];
  if (row === undefined) {
    throw new Error("The retrieval projection claim is no longer active.");
  }
  return row;
}

function activeClaim(
  projectionId: RetrievalProjectionId,
  claimId: RetrievalProjectionClaimId,
): ReturnType<typeof and> {
  return and(
    eq(assetRetrievalProjections.id, projectionId),
    eq(assetRetrievalProjections.claimId, claimId),
  );
}

function operationOf(
  row: AssetRetrievalProjectionOperation,
): RetrievalProjectionOperation {
  return {
    id: row.id,
    kind: row.kind,
    providerFileId: row.providerFileId,
    providerVectorStoreFileId: row.providerVectorStoreFileId,
  };
}

interface CompleteOperationInput {
  readonly projectionId: RetrievalProjectionId;
  readonly operationId: RetrievalProjectionOperationId;
  readonly kind: RetrievalProjectionOperationKind;
  readonly providerFileId: string;
  readonly providerVectorStoreFileId?: string;
}

async function completeOperation(
  tx: DatabaseTransaction,
  input: CompleteOperationInput,
): Promise<boolean> {
  const changed = await tx
    .update(assetRetrievalProjectionOperations)
    .set({
      status: "succeeded",
      providerFileId: input.providerFileId,
      providerVectorStoreFileId: input.providerVectorStoreFileId,
      lastErrorCode: null,
    })
    .where(
      and(
        eq(assetRetrievalProjectionOperations.id, input.operationId),
        eq(assetRetrievalProjectionOperations.projectionId, input.projectionId),
        eq(assetRetrievalProjectionOperations.kind, input.kind),
        eq(assetRetrievalProjectionOperations.status, "pending"),
      ),
    )
    .returning({ id: assetRetrievalProjectionOperations.id });
  return changed.length > 0;
}

async function completeCleanupOperations(
  tx: DatabaseTransaction,
  input: {
    readonly projectionId: RetrievalProjectionId;
    readonly detachOperationId?: RetrievalProjectionOperationId;
    readonly deleteOperationId?: RetrievalProjectionOperationId;
  },
): Promise<void> {
  for (const operation of [
    { id: input.detachOperationId, kind: "detach_file" as const },
    { id: input.deleteOperationId, kind: "delete_file" as const },
  ]) {
    if (operation.id === undefined) continue;
    await tx
      .update(assetRetrievalProjectionOperations)
      .set({ status: "succeeded", lastErrorCode: null })
      .where(
        and(
          eq(assetRetrievalProjectionOperations.id, operation.id),
          eq(
            assetRetrievalProjectionOperations.projectionId,
            input.projectionId,
          ),
          eq(assetRetrievalProjectionOperations.kind, operation.kind),
          eq(assetRetrievalProjectionOperations.status, "pending"),
          isNotNull(assetRetrievalProjectionOperations.providerFileId),
        ),
      );
  }
}

async function recordProjectionAudit(
  tx: DatabaseTransaction,
  representationId: ImageRepresentationId,
  input: {
    readonly action: AuditEventInput["action"];
    readonly projectionId: RetrievalProjectionId;
  },
): Promise<void> {
  const rows = await tx
    .select({ assetId: assetImageRepresentations.assetId })
    .from(assetImageRepresentations)
    .where(eq(assetImageRepresentations.id, representationId))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return;
  await recordAuditEvent(tx, {
    actor: { kind: "system" },
    action: input.action,
    targetType: "asset",
    targetId: row.assetId,
    metadata: {
      projectionId: input.projectionId,
      representationId,
    },
  });
}

function retrievalProjectionId(): RetrievalProjectionId {
  return retrievalProjectionIdSchema.parse(randomUUID());
}
