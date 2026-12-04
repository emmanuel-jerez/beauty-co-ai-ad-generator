import type { HeadBlobResult } from "@vercel/blob";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
} from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type { Asset, BlobUploadIntent } from "~/lib/db/db.types";
import { assets, blobUploadIntents } from "~/lib/db/schema";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import { enqueueOutboxEvent } from "~/lib/outbox/outbox.server";
import {
  ASSET_PROCESSING_REQUESTED_EVENT_TYPE,
  assetProcessingRequestedPayloadSchema,
  canTransitionAssetProcessingStatus,
} from "~/schemas/asset";
import type { OutboxEventType } from "~/schemas/outbox";
import type { BlobUploadIntentId, QuarantinePathname } from "~/schemas/storage";

import { quarantinePathname } from "./storage-paths";
import type {
  BlobUploadIntentDao,
  ExpirationClaim,
  FindUploadIntentInput,
  PreparedUploadIntent,
  ReconcileClaimedUploadInput,
} from "./storage.types";

function firstRow<T>(rows: readonly T[], operation: string): T {
  const row: T | undefined = rows[0];
  if (row === undefined) {
    throw new Error(`Blob upload ${operation} returned no row.`);
  }
  return row;
}

function signableWhere(input: FindUploadIntentInput): ReturnType<typeof and> {
  return and(
    eq(blobUploadIntents.id, input.id),
    eq(blobUploadIntents.actorUserId, input.actorUserId),
    eq(blobUploadIntents.pathname, input.pathname),
    isNull(blobUploadIntents.expiredAt),
    isNull(blobUploadIntents.uploadedAt),
    gte(blobUploadIntents.expiresAt, input.now),
  );
}

function completionMatches(
  intent: BlobUploadIntent,
  input: {
    readonly pathname: QuarantinePathname;
    readonly blob: HeadBlobResult;
  },
): boolean {
  return (
    intent.pathname === input.pathname &&
    intent.contentType === input.blob.contentType &&
    input.blob.pathname === input.pathname &&
    input.blob.size <= intent.maximumSizeInBytes
  );
}

interface RecordCompletedUploadInput {
  readonly id: BlobUploadIntentId;
  readonly assetId: string | null;
  readonly pathname: QuarantinePathname;
  readonly blob: HeadBlobResult;
  readonly quarantineExpiresAt: Date;
}

async function recordCompletedUpload(
  tx: DatabaseTransaction,
  input: RecordCompletedUploadInput,
  processingEventType: OutboxEventType,
): Promise<void> {
  await tx
    .update(blobUploadIntents)
    .set({
      uploadedAt: input.blob.uploadedAt,
      blobSize: input.blob.size,
      etag: input.blob.etag,
      expiresAt: input.quarantineExpiresAt,
      expirationClaimId: null,
      expirationClaimedAt: null,
    })
    .where(eq(blobUploadIntents.id, input.id));

  await recordAuditEvent(tx, {
    actor: { kind: "system" },
    action: "storage.upload.quarantined",
    targetType: "blob_upload",
    targetId: input.id,
    metadata: {
      pathname: input.pathname,
      contentType: input.blob.contentType,
      size: input.blob.size,
      etag: input.blob.etag,
      expiresAt: input.quarantineExpiresAt.toISOString(),
    },
  });

  // Intents that predate the asset domain have no asset to hand over; they
  // complete the Phase 1 way and expiry remains their only exit.
  if (input.assetId !== null) {
    await quarantineAsset(tx, input.assetId, input.blob, processingEventType);
  }
}

/**
 * The handover §10.5–10.6 describes: the completed upload moves its asset
 * `uploading → quarantined`, and the same transaction commits the outbox event
 * that starts processing (invariant 9) — so a callback that fails to record the
 * transition also fails to request work on it, and Vercel's retry replays both.
 */
async function quarantineAsset(
  tx: DatabaseTransaction,
  assetId: string,
  blob: HeadBlobResult,
  processingEventType: OutboxEventType,
): Promise<void> {
  const transitioned: Array<{ id: string }> = await tx
    .update(assets)
    .set({
      processingStatus: "quarantined",
      // A zero-byte object would violate `assets_size_check`; leaving the size
      // unrecorded lets the transition commit, and processing rejects the
      // unreadable original instead of the callback retrying forever.
      sizeInBytes: blob.size > 0 ? blob.size : null,
    })
    .where(
      and(eq(assets.id, assetId), eq(assets.processingStatus, "uploading")),
    )
    .returning({ id: assets.id });
  if (transitioned.length === 0) {
    throw new Error(
      "Upload completion found its asset outside the uploading state.",
    );
  }

  await recordAuditEvent(tx, {
    actor: { kind: "system" },
    action: "asset.quarantined",
    targetType: "asset",
    targetId: assetId,
    metadata: { from: "uploading", to: "quarantined", size: blob.size },
  });

  // A repeated key comes back as a reported duplicate, which is what a
  // retried callback is supposed to produce — never a second processing run.
  await enqueueOutboxEvent(tx, {
    idempotencyKey: outboxIdempotencyKey({
      eventType: processingEventType,
      parts: [assetId],
    }),
    eventType: processingEventType,
    payload: assetProcessingRequestedPayloadSchema.parse({ assetId }),
  });
}

/**
 * The other exit from a non-terminal state: the sweep deleted the quarantine
 * object, so the asset can never become `ready` and lands in `rejected` with
 * the reason recorded (invariant 3) rather than lingering as if work were
 * still coming. Terminal assets are left untouched — deleting an already
 * processed original is retention, not abandonment.
 */
async function rejectAssetForExpiredUpload(
  tx: DatabaseTransaction,
  assetId: string,
  reason: string,
): Promise<void> {
  const rows: Array<{ processingStatus: Asset["processingStatus"] }> = await tx
    .select({ processingStatus: assets.processingStatus })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1)
    .for("update");
  const current = firstRow(rows, "expiry asset lookup");
  if (
    !canTransitionAssetProcessingStatus(current.processingStatus, "rejected")
  ) {
    return;
  }

  await tx
    .update(assets)
    .set({ processingStatus: "rejected", processingRejectionReason: reason })
    .where(eq(assets.id, assetId));

  await recordAuditEvent(tx, {
    actor: { kind: "system" },
    action: "asset.rejected",
    targetType: "asset",
    targetId: assetId,
    metadata: { from: current.processingStatus, to: "rejected", reason },
  });
}

/** Why an expired intent rejected its asset, phrased for the review UI. */
function expiryRejectionReason(claim: ExpirationClaim): string {
  return claim.uploadedAt === null
    ? "The upload was never completed before its authorization expired."
    : "The quarantine window expired before processing completed.";
}

export interface BlobUploadIntentDaoOptions {
  /**
   * The event type completion enqueues to start processing. Overridden only by
   * the database suite, which must keep every outbox idempotency key inside
   * the reserved `db_test` namespace (see `scripts/db-test-sweep.ts`) — the
   * real dispatcher on the shared development branch would otherwise claim a
   * test's event as product work.
   */
  readonly processingEventType?: OutboxEventType;
}

/** The database half of the upload handshake and quarantine expiry. */
export function createBlobUploadIntentDao(
  db: Database,
  options: BlobUploadIntentDaoOptions = {},
): BlobUploadIntentDao {
  const processingEventType: OutboxEventType =
    options.processingEventType ?? ASSET_PROCESSING_REQUESTED_EVENT_TYPE;

  return {
    async create(input): Promise<PreparedUploadIntent> {
      return db.transaction(async (tx) => {
        // The asset is born first (§10.2–10.3): Postgres generates its id,
        // the pathname derives from it, and the intent links back to it, so a
        // completed upload always lands on a typed asset rather than a bare
        // blob.
        const asset: Asset = firstRow(
          await tx
            .insert(assets)
            .values({
              createdByUserId: input.actorUserId,
              purpose: input.purpose,
              originalFilename: input.originalFilename,
              contentType: input.contentType,
            })
            .returning(),
          "asset creation",
        );
        const pathname: QuarantinePathname = quarantinePathname(
          asset.id,
          input.contentType,
        );
        const intent: BlobUploadIntent = firstRow(
          await tx
            .insert(blobUploadIntents)
            .values({
              actorUserId: input.actorUserId,
              assetId: asset.id,
              pathname,
              contentType: input.contentType,
              maximumSizeInBytes: input.maximumSizeInBytes,
              expiresAt: input.expiresAt,
            })
            .returning(),
          "intent creation",
        );

        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: input.actorUserId },
          action: "asset.created",
          targetType: "asset",
          targetId: asset.id,
          metadata: {
            purpose: input.purpose,
            originalFilename: input.originalFilename,
            contentType: input.contentType,
          },
        });
        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: input.actorUserId },
          action: "storage.upload.prepared",
          targetType: "blob_upload",
          targetId: intent.id,
          metadata: {
            pathname,
            contentType: input.contentType,
            maximumSizeInBytes: input.maximumSizeInBytes,
            expiresAt: input.expiresAt.toISOString(),
          },
        });
        return { intent, asset };
      });
    },

    async findSignable(input): Promise<BlobUploadIntent | null> {
      const rows: BlobUploadIntent[] = await db
        .select()
        .from(blobUploadIntents)
        .where(signableWhere(input))
        .limit(1);
      return rows[0] ?? null;
    },

    async markAuthorized(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const rows: Array<{ id: string }> = await tx
          .update(blobUploadIntents)
          .set({ authorizedAt: input.now })
          .where(signableWhere(input))
          .returning({ id: blobUploadIntents.id });
        if (rows.length === 0) {
          return false;
        }

        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: input.actorUserId },
          action: "storage.upload.authorized",
          targetType: "blob_upload",
          targetId: input.id,
          metadata: { pathname: input.pathname },
        });
        return true;
      });
    },

    async completeUpload(input): Promise<"recorded" | "duplicate"> {
      return db.transaction(async (tx) => {
        const rows: BlobUploadIntent[] = await tx
          .select()
          .from(blobUploadIntents)
          .where(eq(blobUploadIntents.id, input.id))
          .limit(1)
          .for("update");
        const intent: BlobUploadIntent = firstRow(rows, "completion lookup");

        if (
          intent.uploadedAt !== null &&
          intent.etag === input.blob.etag &&
          intent.pathname === input.pathname
        ) {
          return "duplicate";
        }
        if (
          intent.expiredAt !== null ||
          intent.expirationClaimId !== null ||
          !completionMatches(intent, input)
        ) {
          throw new Error(
            "Blob upload completion does not match an active server-created intent.",
          );
        }

        await recordCompletedUpload(
          tx,
          { ...input, assetId: intent.assetId },
          processingEventType,
        );
        return "recorded";
      });
    },

    async reconcileClaimedUpload(
      input: ReconcileClaimedUploadInput,
    ): Promise<"recorded" | "lost-claim" | "mismatch"> {
      return db.transaction(async (tx) => {
        const rows: BlobUploadIntent[] = await tx
          .select()
          .from(blobUploadIntents)
          .where(eq(blobUploadIntents.id, input.claim.id))
          .limit(1)
          .for("update");
        const intent: BlobUploadIntent = firstRow(
          rows,
          "claimed upload reconciliation lookup",
        );

        if (
          intent.expiredAt !== null ||
          intent.expirationClaimId !== input.claim.claimId
        ) {
          return "lost-claim";
        }
        if (
          intent.uploadedAt !== null ||
          !completionMatches(intent, {
            pathname: input.claim.pathname,
            blob: input.blob,
          })
        ) {
          return "mismatch";
        }

        await recordCompletedUpload(
          tx,
          {
            id: input.claim.id,
            assetId: intent.assetId,
            pathname: input.claim.pathname,
            blob: input.blob,
            quarantineExpiresAt: input.quarantineExpiresAt,
          },
          processingEventType,
        );
        return "recorded";
      });
    },

    async claimExpired(input): Promise<ExpirationClaim[]> {
      return db.transaction(async (tx) => {
        const due: Array<{ id: BlobUploadIntent["id"] }> = await tx
          .select({ id: blobUploadIntents.id })
          .from(blobUploadIntents)
          .leftJoin(assets, eq(assets.id, blobUploadIntents.assetId))
          .where(
            and(
              isNull(blobUploadIntents.expiredAt),
              // A permanent reference keeps its original. The Library
              // approval action locks this same intent before granting
              // permanence, so the claim and approval protocols have one
              // serial winner rather than a delete-after-approval race.
              or(
                isNull(blobUploadIntents.assetId),
                eq(assets.retentionClass, "temporary"),
              ),
              or(
                and(
                  isNull(blobUploadIntents.uploadedAt),
                  lte(blobUploadIntents.expiresAt, input.unconfirmedBefore),
                ),
                and(
                  isNotNull(blobUploadIntents.uploadedAt),
                  lte(blobUploadIntents.expiresAt, input.now),
                ),
              ),
              or(
                isNull(blobUploadIntents.expirationClaimId),
                lte(blobUploadIntents.expirationClaimedAt, input.staleBefore),
              ),
            ),
          )
          .orderBy(
            asc(blobUploadIntents.expiresAt),
            asc(blobUploadIntents.createdAt),
          )
          .limit(input.limit)
          .for("update", { of: blobUploadIntents, skipLocked: true });

        if (due.length === 0) return [];

        const claimed: BlobUploadIntent[] = await tx
          .update(blobUploadIntents)
          .set({
            expirationClaimId: input.claimId,
            expirationClaimedAt: input.now,
          })
          .where(
            inArray(
              blobUploadIntents.id,
              due.map((row) => row.id),
            ),
          )
          .returning();

        return claimed.map((intent): ExpirationClaim => ({
          id: intent.id,
          assetId: intent.assetId,
          pathname: intent.pathname,
          etag: intent.etag,
          uploadedAt: intent.uploadedAt,
          claimId: input.claimId,
        }));
      });
    },

    async completeExpiration(input): Promise<boolean> {
      return db.transaction(async (tx) => {
        const rows: Array<{ id: string }> = await tx
          .update(blobUploadIntents)
          .set({
            expiredAt: input.now,
            expirationClaimId: null,
            expirationClaimedAt: null,
          })
          .where(
            and(
              eq(blobUploadIntents.id, input.claim.id),
              eq(blobUploadIntents.expirationClaimId, input.claim.claimId),
              isNull(blobUploadIntents.expiredAt),
            ),
          )
          .returning({ id: blobUploadIntents.id });
        if (rows.length === 0) {
          return false;
        }

        await recordAuditEvent(tx, {
          actor: { kind: "system" },
          action: "storage.quarantine.deleted",
          targetType: "blob_upload",
          targetId: input.claim.id,
          metadata: {
            pathname: input.claim.pathname,
            uploadConfirmed: input.claim.uploadedAt !== null,
          },
        });

        if (input.claim.assetId !== null) {
          await rejectAssetForExpiredUpload(
            tx,
            input.claim.assetId,
            expiryRejectionReason(input.claim),
          );
        }
        return true;
      });
    },

    async releaseExpiration(input): Promise<void> {
      await db
        .update(blobUploadIntents)
        .set({ expirationClaimId: null, expirationClaimedAt: null })
        .where(
          and(
            eq(blobUploadIntents.id, input.claim.id),
            eq(blobUploadIntents.expirationClaimId, input.claim.claimId),
            isNull(blobUploadIntents.expiredAt),
          ),
        );
    },
  };
}
