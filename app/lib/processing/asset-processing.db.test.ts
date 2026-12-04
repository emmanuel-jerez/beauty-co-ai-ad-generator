import { randomUUID } from "node:crypto";

import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectConstraintViolation } from "../../../tests/db/constraint-violations";
import { getDatabase } from "~/lib/db/client.server";
import type { Asset, AssetDerivative } from "~/lib/db/db.types";
import {
  assetDerivatives,
  assets,
  auditEvents,
  blobUploadIntents,
  outboxEvents,
  users,
} from "~/lib/db/schema";
import {
  derivativePathname,
  quarantinePathname,
} from "~/lib/storage/storage-paths";
import { createBlobUploadIntentDao } from "~/lib/storage/upload-intent.server";
import { ASSET_REJECTION_REASONS } from "~/schemas/asset-processing";
import {
  sha256ChecksumSchema,
  type AssetProcessingStatus,
} from "~/schemas/asset";
import { outboxEventTypeSchema } from "~/schemas/outbox";
import type {
  QuarantinePathname,
  UploadableAssetPurpose,
} from "~/schemas/storage";

import { createAssetProcessingDao } from "./asset-processing.server";
import type { PersistedDerivative } from "./processing.types";

const RESERVED_PREFIX = "db_test";
const ACTOR_CLERK_ID = `${RESERVED_PREFIX}_processing_${randomUUID()}`;
// The db suite must keep every outbox idempotency key inside the reserved
// namespace: the development deployment's real dispatcher would otherwise claim
// a test's event as product work (scripts/db-test-sweep.ts).
const PROCESSING_EVENT_TYPE = outboxEventTypeSchema.parse(
  `${RESERVED_PREFIX}.asset.processing.requested`,
);
const NOW = new Date("2026-08-23T12:00:00.000Z");
const CHECKSUM = sha256ChecksumSchema.parse("a".repeat(64));

const db = getDatabase();
const dao = createAssetProcessingDao(db);
const intents = createBlobUploadIntentDao(db, {
  processingEventType: PROCESSING_EVENT_TYPE,
});

let actorUserId = "";

async function assetWithUpload(
  processingStatus: AssetProcessingStatus,
  purpose: UploadableAssetPurpose = "library_reference",
): Promise<{ assetId: string; pathname: QuarantinePathname }> {
  const prepared = await intents.create({
    actorUserId,
    purpose,
    originalFilename: "db-test-reference.png",
    contentType: "image/png",
    maximumSizeInBytes: 1024,
    expiresAt: new Date(NOW.getTime() + 60_000),
  });
  if (processingStatus !== "uploading") {
    await db
      .update(assets)
      .set({
        processingStatus,
        ...(processingStatus === "ready" ? { checksumSha256: CHECKSUM } : {}),
        ...(processingStatus === "rejected"
          ? { processingRejectionReason: "placed by the test" }
          : {}),
      })
      .where(eq(assets.id, prepared.asset.id));
  }
  return { assetId: prepared.asset.id, pathname: prepared.intent.pathname };
}

/** An asset with no upload intent at all, which processing must refuse. */
async function assetWithoutUpload(): Promise<string> {
  const rows = await db
    .insert(assets)
    .values({
      createdByUserId: actorUserId,
      purpose: "library_reference",
      originalFilename: "db-test-orphan.png",
      contentType: "image/png",
      processingStatus: "quarantined",
    })
    .returning({ id: assets.id });
  const row = rows[0];
  if (row === undefined) throw new Error("expected an orphan asset");
  return row.id;
}

async function assetRow(id: string): Promise<Asset> {
  const rows = await db.select().from(assets).where(eq(assets.id, id));
  const row = rows[0];
  if (row === undefined) throw new Error(`expected asset ${id}`);
  return row;
}

async function derivativeRows(assetId: string): Promise<AssetDerivative[]> {
  return db
    .select()
    .from(assetDerivatives)
    .where(eq(assetDerivatives.assetId, assetId))
    .orderBy(assetDerivatives.kind);
}

async function auditActions(assetId: string): Promise<string[]> {
  const rows = await db
    .select({ action: auditEvents.action })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetType, "asset"),
        eq(auditEvents.targetId, assetId),
      ),
    )
    .orderBy(auditEvents.createdAt);
  return rows.map((row) => row.action);
}

function derivative(
  assetId: string,
  kind: "preview" | "thumbnail",
  seed: string,
): PersistedDerivative {
  return {
    kind,
    pathname: derivativePathname(assetId, kind, "image/webp"),
    contentType: "image/webp",
    pixelWidth: kind === "preview" ? 1600 : 400,
    pixelHeight: kind === "preview" ? 900 : 225,
    sizeInBytes: kind === "preview" ? 120_000 : 8_000,
    checksumSha256: sha256ChecksumSchema.parse(seed.repeat(64).slice(0, 64)),
  };
}

beforeAll(async () => {
  const rows = await db
    .insert(users)
    .values({
      clerkUserId: ACTOR_CLERK_ID,
      email: `${ACTOR_CLERK_ID}@example.test`,
    })
    .returning({ id: users.id });
  const actor = rows[0];
  if (actor === undefined) throw new Error("expected a processing test actor");
  actorUserId = actor.id;
});

afterAll(async () => {
  // `audit_events.target_id` is text and `asset_derivatives.asset_id` is uuid,
  // so the same set of assets needs two spellings; Postgres has no uuid = text
  // operator to fall back on.
  const reservedAssetIdTexts = db
    .select({ id: sql<string>`${assets.id}::text` })
    .from(assets)
    .where(eq(assets.createdByUserId, actorUserId));
  const reservedAssetIds = db
    .select({ id: assets.id })
    .from(assets)
    .where(eq(assets.createdByUserId, actorUserId));
  const reservedIntentIdTexts = db
    .select({ id: sql<string>`${blobUploadIntents.id}::text` })
    .from(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, actorUserId));
  await db
    .delete(auditEvents)
    .where(
      or(
        eq(auditEvents.actorUserId, actorUserId),
        inArray(auditEvents.targetId, reservedAssetIdTexts),
        inArray(auditEvents.targetId, reservedIntentIdTexts),
      ),
    );
  await db
    .delete(outboxEvents)
    .where(like(outboxEvents.idempotencyKey, `${PROCESSING_EVENT_TYPE}:%`));
  // Derivatives restrict deletes on assets, and intents and assets both
  // restrict up to users, so the order is children first.
  await db
    .delete(assetDerivatives)
    .where(inArray(assetDerivatives.assetId, reservedAssetIds));
  await db
    .delete(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, actorUserId));
  await db.delete(assets).where(eq(assets.createdByUserId, actorUserId));
  await db.delete(users).where(eq(users.id, actorUserId));
});

describe("claiming a quarantined asset", () => {
  it("moves it into processing and records the transition", async () => {
    const { assetId, pathname } = await assetWithUpload("quarantined");

    const claim = await dao.claimForProcessing({ assetId });

    expect(claim.status).toBe("claimed");
    if (claim.status === "claimed") {
      expect(claim.work).toEqual({
        assetId,
        pathname,
        contentType: "image/png",
      });
    }
    expect((await assetRow(assetId)).processingStatus).toBe("processing");
    expect(await auditActions(assetId)).toEqual([
      "asset.created",
      "asset.processing.started",
    ]);
  });

  it("lets a retried event pick up work an earlier attempt started", async () => {
    const { assetId } = await assetWithUpload("quarantined");
    await dao.claimForProcessing({ assetId });

    const again = await dao.claimForProcessing({ assetId });

    // The state machine has no way back to `quarantined`, so re-entry is what
    // makes a killed invocation recoverable at all.
    expect(again.status).toBe("claimed");
    expect((await assetRow(assetId)).processingStatus).toBe("processing");
    // And the history records the transition once, because it happened once.
    expect(await auditActions(assetId)).toEqual([
      "asset.created",
      "asset.processing.started",
    ]);
  });

  it("reports an already-finished asset rather than reprocessing it", async () => {
    for (const status of ["ready", "rejected"] as const) {
      const { assetId } = await assetWithUpload(status);

      const claim = await dao.claimForProcessing({ assetId });

      expect(claim).toEqual({
        status: "already-terminal",
        processingStatus: status,
      });
    }
  });

  it("refuses an asset whose upload has not completed", async () => {
    const { assetId } = await assetWithUpload("uploading");

    const claim = await dao.claimForProcessing({ assetId });

    expect(claim).toEqual({
      status: "not-claimable",
      processingStatus: "uploading",
      detail: "unexpected-state",
    });
    expect((await assetRow(assetId)).processingStatus).toBe("uploading");
  });

  it("refuses an asset with no recorded upload, rather than guessing a pathname", async () => {
    const assetId = await assetWithoutUpload();

    const claim = await dao.claimForProcessing({ assetId });

    expect(claim).toEqual({
      status: "not-claimable",
      processingStatus: "quarantined",
      detail: "no-upload-intent",
    });
  });

  it("reports an event naming an asset that is not there", async () => {
    expect(await dao.claimForProcessing({ assetId: randomUUID() })).toEqual({
      status: "not-found",
    });
  });
});

describe("recording a processed asset", () => {
  it("writes the checksum, the dimensions, both renditions, and the history at once", async () => {
    const { assetId } = await assetWithUpload("quarantined");
    await dao.claimForProcessing({ assetId });

    const result = await dao.recordProcessed({
      assetId,
      checksumSha256: CHECKSUM,
      pixelWidth: 2400,
      pixelHeight: 1350,
      sizeInBytes: 987_654,
      derivatives: [
        derivative(assetId, "preview", "b"),
        derivative(assetId, "thumbnail", "c"),
      ],
    });

    expect(result).toEqual({ recorded: true });
    const asset = await assetRow(assetId);
    expect(asset.processingStatus).toBe("ready");
    expect(asset.checksumSha256).toBe(CHECKSUM);
    expect(asset.pixelWidth).toBe(2400);
    expect(asset.pixelHeight).toBe(1350);
    expect(asset.sizeInBytes).toBe(987_654);
    // Candidacy is automatic for a validated Library-purpose upload; admission
    // and permanence remain a separate human decision (invariant 2).
    expect(asset.referenceStatus).toBe("candidate");
    expect(asset.retentionClass).toBe("temporary");

    const rows = await derivativeRows(assetId);
    expect(rows.map((row) => row.kind)).toEqual(["preview", "thumbnail"]);
    expect(rows.map((row) => row.pathname)).toEqual([
      `previews/${assetId}/preview.webp`,
      `previews/${assetId}/thumbnail.webp`,
    ]);
    expect(await auditActions(assetId)).toEqual([
      "asset.created",
      "asset.processing.started",
      "asset.ready",
      "library.reference.review_requested",
    ]);
  });

  it("keeps a processed workflow input outside Library review", async () => {
    const { assetId } = await assetWithUpload("quarantined", "workflow_input");
    await dao.claimForProcessing({ assetId });

    const result = await dao.recordProcessed({
      assetId,
      checksumSha256: CHECKSUM,
      pixelWidth: 1200,
      pixelHeight: 628,
      sizeInBytes: 123_456,
      derivatives: [derivative(assetId, "preview", "d")],
    });

    expect(result).toEqual({ recorded: true });
    const asset = await assetRow(assetId);
    expect(asset.processingStatus).toBe("ready");
    expect(asset.purpose).toBe("workflow_input");
    expect(asset.referenceStatus).toBe("none");
    expect(asset.retentionClass).toBe("temporary");
    expect(await auditActions(assetId)).toEqual([
      "asset.created",
      "asset.processing.started",
      "asset.ready",
    ]);
  });

  it("recomputes the same rows when an asset is processed twice", async () => {
    const { assetId } = await assetWithUpload("quarantined");
    await dao.claimForProcessing({ assetId });
    await dao.recordProcessed({
      assetId,
      checksumSha256: CHECKSUM,
      pixelWidth: 100,
      pixelHeight: 100,
      sizeInBytes: 100,
      derivatives: [derivative(assetId, "preview", "b")],
    });
    // Put it back as a killed invocation would have left it.
    await db
      .update(assets)
      .set({ processingStatus: "processing", referenceStatus: "none" })
      .where(eq(assets.id, assetId));

    const result = await dao.recordProcessed({
      assetId,
      checksumSha256: CHECKSUM,
      pixelWidth: 100,
      pixelHeight: 100,
      sizeInBytes: 100,
      derivatives: [
        { ...derivative(assetId, "preview", "d"), sizeInBytes: 4_242 },
      ],
    });

    expect(result).toEqual({ recorded: true });
    const rows = await derivativeRows(assetId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sizeInBytes).toBe(4_242);
  });

  it("stands down when something else already finished the asset", async () => {
    const { assetId } = await assetWithUpload("rejected");

    const result = await dao.recordProcessed({
      assetId,
      checksumSha256: CHECKSUM,
      pixelWidth: 100,
      pixelHeight: 100,
      sizeInBytes: 100,
      derivatives: [derivative(assetId, "preview", "b")],
    });

    expect(result).toEqual({ recorded: false, processingStatus: "rejected" });
    expect(await derivativeRows(assetId)).toHaveLength(0);
    expect((await assetRow(assetId)).processingStatus).toBe("rejected");
  });

  it("cannot store a rendition outside this asset's previews prefix", async () => {
    const { assetId } = await assetWithUpload("quarantined");
    await dao.claimForProcessing({ assetId });

    await expectConstraintViolation(
      () =>
        dao.recordProcessed({
          assetId,
          checksumSha256: CHECKSUM,
          pixelWidth: 100,
          pixelHeight: 100,
          sizeInBytes: 100,
          derivatives: [
            {
              ...derivative(assetId, "preview", "b"),
              // @ts-expect-error — a quarantined original is not a derivative pathname.
              pathname: quarantinePathname(assetId, "image/png"),
            },
          ],
        }),
      "asset_derivatives_pathname_check",
    );
    expect((await assetRow(assetId)).processingStatus).toBe("processing");
  });
});

describe("recording a rejection", () => {
  it("writes the reason and the history, and makes the state terminal", async () => {
    const { assetId } = await assetWithUpload("quarantined");
    await dao.claimForProcessing({ assetId });

    const result = await dao.recordRejected({
      assetId,
      reason: ASSET_REJECTION_REASONS.decode,
      reasonKey: "decode",
    });

    expect(result).toEqual({ recorded: true });
    const asset = await assetRow(assetId);
    expect(asset.processingStatus).toBe("rejected");
    expect(asset.processingRejectionReason).toBe(
      ASSET_REJECTION_REASONS.decode,
    );
    expect(await auditActions(assetId)).toEqual([
      "asset.created",
      "asset.processing.started",
      "asset.rejected",
    ]);
  });

  it("rejects a quarantined asset that never reached a sandbox", async () => {
    const { assetId } = await assetWithUpload("quarantined");

    const result = await dao.recordRejected({
      assetId,
      reason: ASSET_REJECTION_REASONS.formatNotAllowed,
      reasonKey: "formatNotAllowed",
    });

    expect(result).toEqual({ recorded: true });
    expect((await assetRow(assetId)).processingStatus).toBe("rejected");
  });

  it("leaves an already-terminal asset exactly as it was", async () => {
    const { assetId } = await assetWithUpload("ready");

    const result = await dao.recordRejected({
      assetId,
      reason: ASSET_REJECTION_REASONS.decode,
      reasonKey: "decode",
    });

    expect(result).toEqual({ recorded: false, processingStatus: "ready" });
    const asset = await assetRow(assetId);
    expect(asset.processingStatus).toBe("ready");
    expect(asset.processingRejectionReason).toBeNull();
  });
});
