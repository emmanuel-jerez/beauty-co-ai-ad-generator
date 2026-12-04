import { and, eq, isNull } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type { Asset } from "~/lib/db/db.types";
import { assets, blobUploadIntents } from "~/lib/db/schema";
import { enqueueApprovedImageRepresentation } from "~/lib/openai/image-representation.server";
import type { ImageRepresentationEventOptions } from "~/lib/openai/image-representation.types";
import {
  canTransitionAssetReferenceStatus,
  type Sha256Checksum,
} from "~/schemas/asset";

import type { AssetReviewDao, AssetReviewResult } from "./assets.types";

interface LockedCandidate {
  readonly processingStatus: Asset["processingStatus"];
  readonly referenceStatus: Asset["referenceStatus"];
  readonly retentionClass: Asset["retentionClass"];
  readonly checksumSha256: Sha256Checksum | null;
  readonly deletedAt: Date | null;
}

async function lockCandidate(
  tx: DatabaseTransaction,
  assetId: string,
): Promise<LockedCandidate | undefined> {
  const rows: LockedCandidate[] = await tx
    .select({
      processingStatus: assets.processingStatus,
      referenceStatus: assets.referenceStatus,
      retentionClass: assets.retentionClass,
      checksumSha256: assets.checksumSha256,
      deletedAt: assets.deletedAt,
    })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1)
    .for("update");
  return rows[0];
}

function isReviewable(
  candidate: LockedCandidate | undefined,
  target: "approved" | "rejected",
): boolean {
  return (
    candidate !== undefined &&
    candidate.processingStatus === "ready" &&
    candidate.referenceStatus === "candidate" &&
    candidate.retentionClass === "temporary" &&
    candidate.checksumSha256 !== null &&
    candidate.deletedAt === null &&
    canTransitionAssetReferenceStatus(candidate.referenceStatus, target)
  );
}

/**
 * The write side of Library governance.
 *
 * Approval and rejection are guarded transitions under row locks and commit
 * with their audit facts. Approval additionally locks the upload intent first,
 * in the same order as the expiry protocol: a sweep that already claimed the
 * original wins and approval refuses, while approval that gets there first
 * grants permanence before a sweep can claim it.
 */
export function createAssetReviewDao(
  db: Database,
  options: ImageRepresentationEventOptions = {},
): AssetReviewDao {
  return {
    async decide(input): Promise<AssetReviewResult> {
      return input.decision === "approve"
        ? approveCandidate(db, input, options)
        : rejectCandidate(db, input);
    },
  };
}

interface ReviewInput {
  readonly assetId: string;
  readonly actorUserId: string;
  readonly decidedAt: Date;
}

async function approveCandidate(
  db: Database,
  input: ReviewInput,
  options: ImageRepresentationEventOptions,
): Promise<AssetReviewResult> {
  return db.transaction(async (tx) => {
    const intentRows: Array<{
      uploadedAt: Date | null;
      expiredAt: Date | null;
      expirationClaimId: string | null;
    }> = await tx
      .select({
        uploadedAt: blobUploadIntents.uploadedAt,
        expiredAt: blobUploadIntents.expiredAt,
        expirationClaimId: blobUploadIntents.expirationClaimId,
      })
      .from(blobUploadIntents)
      .where(eq(blobUploadIntents.assetId, input.assetId))
      .limit(1)
      .for("update");
    const intent = intentRows[0];

    if (
      intent === undefined ||
      intent.uploadedAt === null ||
      intent.expiredAt !== null ||
      intent.expirationClaimId !== null
    ) {
      return { status: "original-unavailable" };
    }

    const candidate: LockedCandidate | undefined = await lockCandidate(
      tx,
      input.assetId,
    );
    if (!isReviewable(candidate, "approved")) {
      return { status: "not-candidate" };
    }
    if (candidate === undefined || candidate.checksumSha256 === null) {
      return { status: "not-candidate" };
    }

    const changed: Array<{ id: string }> = await tx
      .update(assets)
      .set({
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: input.decidedAt,
        approvedByUserId: input.actorUserId,
        expiresAt: null,
      })
      .where(
        and(
          eq(assets.id, input.assetId),
          eq(assets.processingStatus, "ready"),
          eq(assets.referenceStatus, "candidate"),
          eq(assets.retentionClass, "temporary"),
          isNull(assets.deletedAt),
        ),
      )
      .returning({ id: assets.id });
    if (changed.length === 0) return { status: "not-candidate" };

    await recordAuditEvent(tx, {
      actor: { kind: "user", userId: input.actorUserId },
      action: "library.reference.approved",
      targetType: "asset",
      targetId: input.assetId,
      metadata: {
        referenceStatus: { from: "candidate", to: "approved" },
        retentionClass: { from: "temporary", to: "permanent" },
      },
    });
    await enqueueApprovedImageRepresentation(
      tx,
      {
        assetId: input.assetId,
        sourceChecksumSha256: candidate.checksumSha256,
      },
      options,
    );
    return { status: "approved" };
  });
}

async function rejectCandidate(
  db: Database,
  input: ReviewInput,
): Promise<AssetReviewResult> {
  return db.transaction(async (tx) => {
    const candidate: LockedCandidate | undefined = await lockCandidate(
      tx,
      input.assetId,
    );
    if (!isReviewable(candidate, "rejected")) {
      return { status: "not-candidate" };
    }

    const changed: Array<{ id: string }> = await tx
      .update(assets)
      .set({ referenceStatus: "rejected" })
      .where(
        and(
          eq(assets.id, input.assetId),
          eq(assets.processingStatus, "ready"),
          eq(assets.referenceStatus, "candidate"),
          eq(assets.retentionClass, "temporary"),
          isNull(assets.deletedAt),
        ),
      )
      .returning({ id: assets.id });
    if (changed.length === 0) return { status: "not-candidate" };

    await recordAuditEvent(tx, {
      actor: { kind: "user", userId: input.actorUserId },
      action: "library.reference.rejected",
      targetType: "asset",
      targetId: input.assetId,
      metadata: { referenceStatus: { from: "candidate", to: "rejected" } },
    });
    return { status: "rejected" };
  });
}
