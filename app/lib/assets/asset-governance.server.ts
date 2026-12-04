import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import type { Asset } from "~/lib/db/db.types";
import { assets } from "~/lib/db/schema";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import { enqueueOutboxEvent } from "~/lib/outbox/outbox.server";
import {
  ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE,
  canTransitionAssetReferenceStatus,
} from "~/schemas/asset";
import type { OutboxEventType } from "~/schemas/outbox";

import type {
  AssetGovernanceCommand,
  AssetGovernanceDao,
  AssetGovernanceEventOptions,
  AssetGovernanceResult,
} from "./assets.types";

interface LockedApprovedReference {
  readonly id: Asset["id"];
  readonly processingStatus: Asset["processingStatus"];
  readonly referenceStatus: Asset["referenceStatus"];
  readonly retentionClass: Asset["retentionClass"];
  readonly approvedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly supersededByAssetId: string | null;
}

async function lockReferences(
  tx: DatabaseTransaction,
  assetIds: readonly string[],
): Promise<LockedApprovedReference[]> {
  return (
    tx
      .select({
        id: assets.id,
        processingStatus: assets.processingStatus,
        referenceStatus: assets.referenceStatus,
        retentionClass: assets.retentionClass,
        approvedAt: assets.approvedAt,
        deletedAt: assets.deletedAt,
        supersededByAssetId: assets.supersededByAssetId,
      })
      .from(assets)
      .where(inArray(assets.id, [...assetIds]))
      // A supersession locks both rows in UUID order. Opposite concurrent
      // commands therefore serialize rather than deadlocking or creating a
      // replacement cycle from two independently valid snapshots.
      .orderBy(asc(assets.id))
      .for("update")
  );
}

function isCurrentApprovedReference(
  reference: LockedApprovedReference | undefined,
): reference is LockedApprovedReference {
  return (
    reference !== undefined &&
    reference.processingStatus === "ready" &&
    reference.referenceStatus === "approved" &&
    reference.retentionClass === "permanent" &&
    reference.approvedAt !== null &&
    reference.deletedAt === null &&
    reference.supersededByAssetId === null
  );
}

/**
 * The terminal write side of Library governance.
 *
 * Bytes and approval facts remain untouched. The transaction changes current
 * Library eligibility, records who acted and why, and commits the durable
 * desired-absent retrieval-projection intent MR-06D will consume.
 */
export function createAssetGovernanceDao(
  db: Database,
  options: AssetGovernanceEventOptions = {},
): AssetGovernanceDao {
  const eventType: OutboxEventType =
    options.eventTypeOverride ?? ASSET_PROJECTION_ABSENCE_REQUESTED_EVENT_TYPE;
  return {
    async change(input): Promise<AssetGovernanceResult> {
      return input.action === "remove-reference"
        ? removeApprovedReference(db, input, eventType)
        : supersedeApprovedReference(db, input, eventType);
    },
  };
}

async function removeApprovedReference(
  db: Database,
  input: Extract<
    AssetGovernanceCommand,
    { readonly action: "remove-reference" }
  >,
  eventType: OutboxEventType,
): Promise<AssetGovernanceResult> {
  return db.transaction(async (tx) => {
    const source: LockedApprovedReference | undefined = (
      await lockReferences(tx, [input.assetId])
    )[0];
    if (!isCurrentApprovedReference(source)) {
      return { status: "not-approved" };
    }

    const changed: Array<{ id: string }> = await tx
      .update(assets)
      .set({ deletedAt: input.changedAt })
      .where(currentApprovedReference(input.assetId))
      .returning({ id: assets.id });
    if (changed.length === 0) return { status: "not-approved" };

    await recordAuditEvent(tx, {
      actor: { kind: "user", userId: input.actorUserId },
      action: "library.reference.removed",
      targetType: "asset",
      targetId: input.assetId,
      metadata: { reason: input.reason },
    });
    await enqueueProjectionAbsence(tx, input.assetId, eventType);
    return { status: "removed" };
  });
}

async function supersedeApprovedReference(
  db: Database,
  input: Extract<
    AssetGovernanceCommand,
    { readonly action: "supersede-reference" }
  >,
  eventType: OutboxEventType,
): Promise<AssetGovernanceResult> {
  if (input.assetId === input.replacementAssetId) {
    return { status: "same-reference" };
  }

  return db.transaction(async (tx) => {
    const locked: LockedApprovedReference[] = await lockReferences(tx, [
      input.assetId,
      input.replacementAssetId,
    ]);
    const source: LockedApprovedReference | undefined = locked.find(
      (reference) => reference.id === input.assetId,
    );
    if (!isCurrentApprovedReference(source)) {
      return { status: "not-approved" };
    }

    const replacement: LockedApprovedReference | undefined = locked.find(
      (reference) => reference.id === input.replacementAssetId,
    );
    if (!isCurrentApprovedReference(replacement)) {
      return { status: "replacement-not-approved" };
    }
    if (
      !canTransitionAssetReferenceStatus(source.referenceStatus, "superseded")
    ) {
      return { status: "not-approved" };
    }

    const changed: Array<{ id: string }> = await tx
      .update(assets)
      .set({
        referenceStatus: "superseded",
        supersededByAssetId: replacement.id,
      })
      .where(currentApprovedReference(input.assetId))
      .returning({ id: assets.id });
    if (changed.length === 0) return { status: "not-approved" };

    await recordAuditEvent(tx, {
      actor: { kind: "user", userId: input.actorUserId },
      action: "library.reference.superseded",
      targetType: "asset",
      targetId: input.assetId,
      metadata: {
        reason: input.reason,
        replacementAssetId: replacement.id,
        referenceStatus: { from: "approved", to: "superseded" },
      },
    });
    await enqueueProjectionAbsence(tx, input.assetId, eventType);
    return { status: "superseded" };
  });
}

function currentApprovedReference(assetId: string): ReturnType<typeof and> {
  return and(
    eq(assets.id, assetId),
    eq(assets.processingStatus, "ready"),
    eq(assets.referenceStatus, "approved"),
    eq(assets.retentionClass, "permanent"),
    isNull(assets.deletedAt),
    isNull(assets.supersededByAssetId),
  );
}

async function enqueueProjectionAbsence(
  tx: DatabaseTransaction,
  assetId: string,
  eventType: OutboxEventType,
): Promise<void> {
  await enqueueOutboxEvent(tx, {
    eventType,
    idempotencyKey: outboxIdempotencyKey({
      eventType,
      parts: [assetId],
    }),
    payload: { assetId },
  });
}
