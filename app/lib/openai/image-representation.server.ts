import { randomUUID } from "node:crypto";

import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
} from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type {
  AssetImageRepresentationJob,
  AssetImageRepresentation,
} from "~/lib/db/db.types";
import {
  assetDerivatives,
  assetImageRepresentationJobs,
  assetImageRepresentations,
  assets,
  outboxEvents,
} from "~/lib/db/schema";
import { enqueueOutboxEvent } from "~/lib/outbox/outbox.server";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import type { Sha256Checksum } from "~/schemas/asset";
import {
  IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE,
  imageRepresentationIdSchema,
  imageRepresentationJobIdSchema,
  type ImageRepresentationJobId,
} from "~/schemas/image-representation";
import type { OutboxEventType } from "~/schemas/outbox";

import { CURRENT_IMAGE_REPRESENTATION } from "./image-representation-policy";
import type {
  ClaimImageRepresentationResult,
  ImageRepresentationDao,
  ImageRepresentationEventOptions,
  RecordImageRepresentationInput,
  RetryImageRepresentationResult,
} from "./image-representation.types";

const DELIVERY_EXHAUSTED_ERROR_CODE = "delivery_exhausted";

interface ApprovedImageInput {
  readonly assetId: string;
  readonly sourceChecksumSha256: Sha256Checksum;
}

/**
 * Create the logical job and its first delivery in the caller's transaction.
 * Approval uses this directly so permanence and the enrichment intent cannot
 * commit independently.
 */
export async function enqueueApprovedImageRepresentation(
  tx: DatabaseTransaction,
  input: ApprovedImageInput,
  options: ImageRepresentationEventOptions = {},
): Promise<boolean> {
  const jobId: ImageRepresentationJobId =
    imageRepresentationJobIdSchema.parse(randomUUID());
  const inserted: Array<{ id: ImageRepresentationJobId }> = await tx
    .insert(assetImageRepresentationJobs)
    .values({
      id: jobId,
      assetId: input.assetId,
      kind: CURRENT_IMAGE_REPRESENTATION.kind,
      sourceChecksumSha256: input.sourceChecksumSha256,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
    })
    .onConflictDoNothing()
    .returning({ id: assetImageRepresentationJobs.id });
  const job = inserted[0];
  if (job === undefined) return false;

  await enqueueJobDelivery(tx, {
    eventType: imageRepresentationEventType(options),
    jobId: job.id,
    assetId: input.assetId,
    sourceChecksumSha256: input.sourceChecksumSha256,
    representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
    retryGeneration: 0,
  });
  return true;
}

export function createImageRepresentationDao(
  db: Database,
  options: ImageRepresentationEventOptions = {},
): ImageRepresentationDao {
  const eventType: OutboxEventType = imageRepresentationEventType(options);

  return {
    async claim(input): Promise<ClaimImageRepresentationResult> {
      return db.transaction(async (tx) => {
        const rows: AssetImageRepresentationJob[] = await tx
          .select()
          .from(assetImageRepresentationJobs)
          .where(eq(assetImageRepresentationJobs.id, input.jobId))
          .limit(1)
          .for("update");
        const job = rows[0];
        if (job === undefined) return { status: "not-found" };
        if (
          job.kind !== input.contract.kind ||
          job.representationVersion !== input.contract.representationVersion
        ) {
          return { status: "unsupported-version" };
        }
        if (
          job.assetId !== input.assetId ||
          job.sourceChecksumSha256 !== input.sourceChecksumSha256 ||
          job.representationVersion !== input.representationVersion ||
          job.retryGeneration !== input.retryGeneration
        ) {
          return { status: "stale-event" };
        }
        if (job.status === "ready") return { status: "already-ready" };
        if (job.status === "failed") return { status: "stale-event" };

        const workRows = await tx
          .select({
            assetId: assets.id,
            checksumSha256: assets.checksumSha256,
            pathname: assetDerivatives.pathname,
            contentType: assetDerivatives.contentType,
          })
          .from(assets)
          .innerJoin(
            assetDerivatives,
            and(
              eq(assetDerivatives.assetId, assets.id),
              eq(assetDerivatives.kind, "preview"),
            ),
          )
          .where(
            and(
              eq(assets.id, job.assetId),
              eq(assets.processingStatus, "ready"),
              eq(assets.referenceStatus, "approved"),
              eq(assets.retentionClass, "permanent"),
              isNull(assets.deletedAt),
              eq(assets.checksumSha256, job.sourceChecksumSha256),
            ),
          )
          .limit(1);
        const source = workRows[0];
        if (source === undefined || source.checksumSha256 === null) {
          return { status: "not-eligible" };
        }

        await tx
          .update(assetImageRepresentationJobs)
          .set({
            status: "processing",
            attemptCount: sql`${assetImageRepresentationJobs.attemptCount} + 1`,
            lastAttemptAt: input.attemptedAt,
            lastErrorCode: null,
          })
          .where(eq(assetImageRepresentationJobs.id, job.id));

        return {
          status: "claimed",
          work: {
            jobId: job.id,
            assetId: job.assetId,
            sourceChecksumSha256: job.sourceChecksumSha256,
            representationVersion: job.representationVersion,
            retryGeneration: job.retryGeneration,
            pathname: source.pathname,
            contentType: source.contentType,
          },
        };
      });
    },

    async recordReady(input): Promise<boolean> {
      return db.transaction(async (tx) => recordReady(tx, input));
    },

    async recordAttemptFailure(input): Promise<void> {
      await db.transaction(async (tx) => {
        const rows: AssetImageRepresentationJob[] = await tx
          .select()
          .from(assetImageRepresentationJobs)
          .where(eq(assetImageRepresentationJobs.id, input.work.jobId))
          .limit(1)
          .for("update");
        const job = rows[0];
        if (
          job === undefined ||
          job.status === "ready" ||
          job.retryGeneration !== input.work.retryGeneration
        ) {
          return;
        }

        await tx
          .update(assetImageRepresentationJobs)
          .set({
            status: input.terminal ? "failed" : "pending",
            lastErrorCode: input.terminal ? input.errorCode : null,
          })
          .where(eq(assetImageRepresentationJobs.id, job.id));

        if (input.terminal) {
          await recordAuditEvent(tx, {
            actor: { kind: "system" },
            action: "asset.image_representation.failed",
            targetType: "asset",
            targetId: job.assetId,
            metadata: {
              jobId: job.id,
              representationVersion: job.representationVersion,
              errorCode: input.errorCode,
            },
          });
        }
      });
    },

    async reconcileFailedDeliveries(): Promise<number> {
      return db.transaction(async (tx) => {
        const activeJobs: AssetImageRepresentationJob[] = await tx
          .select()
          .from(assetImageRepresentationJobs)
          .where(
            inArray(assetImageRepresentationJobs.status, [
              "pending",
              "processing",
            ]),
          )
          .for("update");
        if (activeJobs.length === 0) return 0;

        const jobByDeliveryKey = new Map(
          activeJobs.map((job) => [
            outboxIdempotencyKey({
              eventType,
              parts: [job.id, String(job.retryGeneration)],
            }),
            job,
          ]),
        );
        const failedDeliveries = await tx
          .select({
            idempotencyKey: outboxEvents.idempotencyKey,
            eventId: outboxEvents.id,
          })
          .from(outboxEvents)
          .where(
            and(
              eq(outboxEvents.eventType, eventType),
              eq(outboxEvents.status, "failed"),
              inArray(outboxEvents.idempotencyKey, [
                ...jobByDeliveryKey.keys(),
              ]),
            ),
          );

        let reconciled = 0;
        for (const delivery of failedDeliveries) {
          const job = jobByDeliveryKey.get(delivery.idempotencyKey);
          if (job === undefined) continue;
          await tx
            .update(assetImageRepresentationJobs)
            .set({
              status: "failed",
              lastErrorCode: DELIVERY_EXHAUSTED_ERROR_CODE,
            })
            .where(eq(assetImageRepresentationJobs.id, job.id));
          await recordAuditEvent(tx, {
            actor: { kind: "system" },
            action: "asset.image_representation.failed",
            targetType: "asset",
            targetId: job.assetId,
            metadata: {
              jobId: job.id,
              representationVersion: job.representationVersion,
              retryGeneration: job.retryGeneration,
              eventId: delivery.eventId,
              errorCode: DELIVERY_EXHAUSTED_ERROR_CODE,
            },
          });
          reconciled += 1;
        }
        return reconciled;
      });
    },

    async reconcileCurrent(input): Promise<number> {
      return db.transaction(async (tx) => {
        const candidates = await tx
          .select({
            assetId: assets.id,
            sourceChecksumSha256: assets.checksumSha256,
          })
          .from(assets)
          .where(
            and(
              eq(assets.processingStatus, "ready"),
              eq(assets.referenceStatus, "approved"),
              eq(assets.retentionClass, "permanent"),
              isNull(assets.deletedAt),
              isNotNull(assets.checksumSha256),
              notExists(
                tx
                  .select({ id: assetImageRepresentationJobs.id })
                  .from(assetImageRepresentationJobs)
                  .where(
                    and(
                      eq(assetImageRepresentationJobs.assetId, assets.id),
                      eq(
                        assetImageRepresentationJobs.sourceChecksumSha256,
                        assets.checksumSha256,
                      ),
                      eq(
                        assetImageRepresentationJobs.kind,
                        CURRENT_IMAGE_REPRESENTATION.kind,
                      ),
                      eq(
                        assetImageRepresentationJobs.representationVersion,
                        CURRENT_IMAGE_REPRESENTATION.representationVersion,
                      ),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(assets.approvedAt, assets.id)
          .limit(input.limit);

        let enqueued = 0;
        for (const candidate of candidates) {
          if (candidate.sourceChecksumSha256 === null) continue;
          const created: boolean = await enqueueApprovedImageRepresentation(
            tx,
            {
              assetId: candidate.assetId,
              sourceChecksumSha256: candidate.sourceChecksumSha256,
            },
            options,
          );
          if (created) enqueued += 1;
        }
        return enqueued;
      });
    },

    async retryFailed(input): Promise<RetryImageRepresentationResult> {
      return db.transaction(async (tx) => {
        const assetRows = await tx
          .select({ checksumSha256: assets.checksumSha256 })
          .from(assets)
          .where(
            and(
              eq(assets.id, input.assetId),
              eq(assets.processingStatus, "ready"),
              eq(assets.referenceStatus, "approved"),
              eq(assets.retentionClass, "permanent"),
              isNull(assets.deletedAt),
              isNotNull(assets.checksumSha256),
            ),
          )
          .limit(1)
          .for("update");
        const asset = assetRows[0];
        if (asset === undefined || asset.checksumSha256 === null) {
          return { status: "not-eligible" };
        }

        const jobRows: AssetImageRepresentationJob[] = await tx
          .select()
          .from(assetImageRepresentationJobs)
          .where(
            and(
              eq(assetImageRepresentationJobs.assetId, input.assetId),
              eq(
                assetImageRepresentationJobs.sourceChecksumSha256,
                asset.checksumSha256,
              ),
              eq(
                assetImageRepresentationJobs.kind,
                CURRENT_IMAGE_REPRESENTATION.kind,
              ),
              eq(
                assetImageRepresentationJobs.representationVersion,
                CURRENT_IMAGE_REPRESENTATION.representationVersion,
              ),
            ),
          )
          .limit(1)
          .for("update");
        const job = jobRows[0];
        if (job === undefined || job.status !== "failed") {
          return { status: "not-failed" };
        }

        const retryGeneration: number = job.retryGeneration + 1;
        await tx
          .update(assetImageRepresentationJobs)
          .set({
            status: "pending",
            retryGeneration,
            lastErrorCode: null,
          })
          .where(eq(assetImageRepresentationJobs.id, job.id));
        await enqueueJobDelivery(tx, {
          eventType,
          jobId: job.id,
          assetId: job.assetId,
          sourceChecksumSha256: job.sourceChecksumSha256,
          representationVersion: job.representationVersion,
          retryGeneration,
        });
        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: input.actorUserId },
          action: "asset.image_representation.retry_requested",
          targetType: "asset",
          targetId: job.assetId,
          metadata: {
            jobId: job.id,
            representationVersion: job.representationVersion,
            retryGeneration,
            requestedAt: input.requestedAt.toISOString(),
          },
        });
        return { status: "queued" };
      });
    },
  };
}

async function recordReady(
  tx: DatabaseTransaction,
  input: RecordImageRepresentationInput,
): Promise<boolean> {
  const jobRows: AssetImageRepresentationJob[] = await tx
    .select()
    .from(assetImageRepresentationJobs)
    .where(eq(assetImageRepresentationJobs.id, input.work.jobId))
    .limit(1)
    .for("update");
  const job = jobRows[0];
  if (
    job === undefined ||
    job.status === "ready" ||
    job.retryGeneration !== input.work.retryGeneration ||
    job.kind !== input.contract.kind ||
    job.representationVersion !== input.contract.representationVersion
  ) {
    return false;
  }

  const eligible = await tx
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        eq(assets.id, job.assetId),
        eq(assets.processingStatus, "ready"),
        eq(assets.referenceStatus, "approved"),
        eq(assets.retentionClass, "permanent"),
        isNull(assets.deletedAt),
        eq(assets.checksumSha256, job.sourceChecksumSha256),
      ),
    )
    .limit(1);
  if (eligible.length === 0) return false;

  const representationId = imageRepresentationId();
  const inserted: Array<{ id: AssetImageRepresentation["id"] }> = await tx
    .insert(assetImageRepresentations)
    .values({
      id: representationId,
      assetId: job.assetId,
      kind: job.kind,
      sourceChecksumSha256: job.sourceChecksumSha256,
      representationVersion: job.representationVersion,
      schemaVersion: input.contract.schemaVersion,
      promptVersion: input.contract.promptVersion,
      modelRouteVersion: input.contract.modelRouteVersion,
      model: input.model,
      profile: input.profile,
      searchableMarkdown: input.searchableMarkdown,
      providerResponseId: input.responseId,
      usage: input.usage,
    })
    .onConflictDoNothing({
      target: [
        assetImageRepresentations.assetId,
        assetImageRepresentations.sourceChecksumSha256,
        assetImageRepresentations.kind,
        assetImageRepresentations.representationVersion,
      ],
    })
    .returning({ id: assetImageRepresentations.id });
  let persistedId = inserted[0]?.id;
  if (persistedId === undefined) {
    const existing = await tx
      .select({ id: assetImageRepresentations.id })
      .from(assetImageRepresentations)
      .where(
        and(
          eq(assetImageRepresentations.assetId, job.assetId),
          eq(
            assetImageRepresentations.sourceChecksumSha256,
            job.sourceChecksumSha256,
          ),
          eq(assetImageRepresentations.kind, job.kind),
          eq(
            assetImageRepresentations.representationVersion,
            job.representationVersion,
          ),
        ),
      )
      .limit(1);
    persistedId = existing[0]?.id;
  }
  if (persistedId === undefined) {
    throw new Error("The image representation could not be persisted.");
  }

  await tx
    .update(assetImageRepresentationJobs)
    .set({
      status: "ready",
      resultRepresentationId: persistedId,
      lastErrorCode: null,
    })
    .where(eq(assetImageRepresentationJobs.id, job.id));
  await recordAuditEvent(tx, {
    actor: { kind: "system" },
    action: "asset.image_representation.ready",
    targetType: "asset",
    targetId: job.assetId,
    metadata: {
      jobId: job.id,
      representationId: persistedId,
      representationVersion: job.representationVersion,
    },
  });
  return true;
}

interface EnqueueJobDeliveryInput {
  readonly eventType: OutboxEventType;
  readonly jobId: ImageRepresentationJobId;
  readonly assetId: string;
  readonly sourceChecksumSha256: Sha256Checksum;
  readonly representationVersion: string;
  readonly retryGeneration: number;
}

async function enqueueJobDelivery(
  tx: DatabaseTransaction,
  input: EnqueueJobDeliveryInput,
): Promise<void> {
  await enqueueOutboxEvent(tx, {
    eventType: input.eventType,
    idempotencyKey: outboxIdempotencyKey({
      eventType: input.eventType,
      parts: [input.jobId, String(input.retryGeneration)],
    }),
    payload: {
      jobId: input.jobId,
      assetId: input.assetId,
      sourceChecksumSha256: input.sourceChecksumSha256,
      representationVersion: input.representationVersion,
      retryGeneration: input.retryGeneration,
    },
  });
}

function imageRepresentationEventType(
  options: ImageRepresentationEventOptions,
): OutboxEventType {
  const override = options.eventTypeOverride;
  if (override === undefined) return IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE;
  if (!override.startsWith("db_test.")) {
    throw new Error(
      "An image-representation event override must stay inside the reserved db_test namespace.",
    );
  }
  return override;
}

function imageRepresentationId(): AssetImageRepresentation["id"] {
  return imageRepresentationIdSchema.parse(randomUUID());
}
