import { randomUUID } from "node:crypto";

import { and, eq, inArray, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import type { Asset, BlobUploadIntent } from "~/lib/db/db.types";
import {
  assetImageRepresentationJobs,
  assetImageRepresentations,
  assets,
  auditEvents,
  blobUploadIntents,
  outboxEvents,
  users,
} from "~/lib/db/schema";
import type {
  BlobGateway,
  BlobUploadIntentDao,
} from "~/lib/storage/storage.types";
import { STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS } from "~/lib/storage/storage-policy";
import { UploadExpiryPersistenceError } from "~/lib/storage/upload-expiry-errors.server";
import { sweepExpiredUploads } from "~/lib/storage/upload-expiry.server";
import { createBlobUploadIntentDao } from "~/lib/storage/upload-intent.server";
import { sha256ChecksumSchema } from "~/schemas/asset";
import { outboxEventTypeSchema } from "~/schemas/outbox";
import {
  uploadExpirationClaimIdSchema,
  type UploadExpirationClaimId,
} from "~/schemas/storage";

import { createAssetReviewDao } from "./asset-review.server";

const RESERVED_PREFIX = "db_test";
const UPLOADER_CLERK_ID = `${RESERVED_PREFIX}_review_uploader_${randomUUID()}`;
const REVIEWER_CLERK_ID = `${RESERVED_PREFIX}_review_decider_${randomUUID()}`;
const NOW = new Date("2026-08-25T18:00:00.000Z");
const CHECKSUM = sha256ChecksumSchema.parse("d".repeat(64));

const db = getDatabase();
const IMAGE_REPRESENTATION_EVENT_TYPE = outboxEventTypeSchema.parse(
  `db_test.image_representation_${randomUUID().replaceAll("-", "_")}`,
);
const review = createAssetReviewDao(db, {
  eventTypeOverride: IMAGE_REPRESENTATION_EVENT_TYPE,
});
const uploads = createBlobUploadIntentDao(db);

let uploaderUserId = "";
let reviewerUserId = "";

async function createUser(
  clerkUserId: string,
  displayName: string,
): Promise<string> {
  const rows = await db
    .insert(users)
    .values({
      clerkUserId,
      email: `${clerkUserId}@example.test`,
      displayName,
    })
    .returning({ id: users.id });
  const row = rows[0];
  if (row === undefined) throw new Error(`expected user ${clerkUserId}`);
  return row.id;
}

async function seedCandidate(): Promise<{
  readonly asset: Asset;
  readonly intent: BlobUploadIntent;
}> {
  const prepared = await uploads.create({
    actorUserId: uploaderUserId,
    purpose: "library_reference",
    originalFilename: "db-test-library-reference.png",
    contentType: "image/png",
    maximumSizeInBytes: 4096,
    expiresAt: new Date(NOW.getTime() - 60_000),
  });
  await db
    .update(blobUploadIntents)
    .set({
      uploadedAt: new Date(NOW.getTime() - 120_000),
      blobSize: 4096,
      etag: `db-test-etag-${prepared.asset.id}`,
      expiresAt: new Date(NOW.getTime() - 60_000),
    })
    .where(eq(blobUploadIntents.id, prepared.intent.id));
  const rows: Asset[] = await db
    .update(assets)
    .set({
      processingStatus: "ready",
      referenceStatus: "candidate",
      checksumSha256: CHECKSUM,
      sizeInBytes: 4096,
    })
    .where(eq(assets.id, prepared.asset.id))
    .returning();
  const asset = rows[0];
  if (asset === undefined) throw new Error("expected a ready candidate");
  const intents: BlobUploadIntent[] = await db
    .select()
    .from(blobUploadIntents)
    .where(eq(blobUploadIntents.id, prepared.intent.id));
  const intent = intents[0];
  if (intent === undefined) throw new Error("expected the candidate intent");
  return { asset, intent };
}

async function assetRow(id: string): Promise<Asset> {
  const rows: Asset[] = await db.select().from(assets).where(eq(assets.id, id));
  const row = rows[0];
  if (row === undefined) throw new Error(`expected asset ${id}`);
  return row;
}

async function reviewEvents(
  assetId: string,
): Promise<Array<{ readonly action: string; readonly metadata: unknown }>> {
  return db
    .select({ action: auditEvents.action, metadata: auditEvents.metadata })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetType, "asset"),
        eq(auditEvents.targetId, assetId),
        or(
          eq(auditEvents.action, "library.reference.approved"),
          eq(auditEvents.action, "library.reference.rejected"),
        ),
      ),
    );
}

function claimId(): UploadExpirationClaimId {
  return uploadExpirationClaimIdSchema.parse(randomUUID());
}

beforeAll(async () => {
  uploaderUserId = await createUser(UPLOADER_CLERK_ID, "Upload Owner");
  reviewerUserId = await createUser(REVIEWER_CLERK_ID, "Library Reviewer");
});

afterAll(async () => {
  const actorIds = [uploaderUserId, reviewerUserId];
  const seededAssetIdTexts = db
    .select({ id: sql<string>`${assets.id}::text` })
    .from(assets)
    .where(eq(assets.createdByUserId, uploaderUserId));
  const seededAssetIds = db
    .select({ id: assets.id })
    .from(assets)
    .where(eq(assets.createdByUserId, uploaderUserId));
  const seededIntentIdTexts = db
    .select({ id: sql<string>`${blobUploadIntents.id}::text` })
    .from(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, uploaderUserId));
  await db
    .delete(auditEvents)
    .where(
      or(
        inArray(auditEvents.actorUserId, actorIds),
        inArray(auditEvents.targetId, seededAssetIdTexts),
        inArray(auditEvents.targetId, seededIntentIdTexts),
      ),
    );
  await db
    .delete(outboxEvents)
    .where(eq(outboxEvents.eventType, IMAGE_REPRESENTATION_EVENT_TYPE));
  await db
    .delete(assetImageRepresentationJobs)
    .where(inArray(assetImageRepresentationJobs.assetId, seededAssetIds));
  await db
    .delete(assetImageRepresentations)
    .where(inArray(assetImageRepresentations.assetId, seededAssetIds));
  await db
    .delete(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, uploaderUserId));
  await db.delete(assets).where(eq(assets.createdByUserId, uploaderUserId));
  await db.delete(users).where(inArray(users.id, actorIds));
});

describe("governed Library decisions", () => {
  it("rolls approval back when its enrichment delivery cannot be formed", async () => {
    const { asset } = await seedCandidate();
    const overlongEventType = outboxEventTypeSchema.parse(
      `db_test.${"a".repeat(500)}`,
    );
    const cannotDeliver = createAssetReviewDao(db, {
      eventTypeOverride: overlongEventType,
    });

    await expect(
      cannotDeliver.decide({
        assetId: asset.id,
        actorUserId: reviewerUserId,
        decision: "approve",
        decidedAt: NOW,
      }),
    ).rejects.toThrow();

    expect(await assetRow(asset.id)).toMatchObject({
      referenceStatus: "candidate",
      retentionClass: "temporary",
      approvedAt: null,
      approvedByUserId: null,
    });
    expect(await reviewEvents(asset.id)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, asset.id)),
    ).toHaveLength(0);
  });

  it("approves a ready candidate, grants permanence, and records the actor", async () => {
    const { asset } = await seedCandidate();

    const result = await review.decide({
      assetId: asset.id,
      actorUserId: reviewerUserId,
      decision: "approve",
      decidedAt: NOW,
    });

    expect(result).toEqual({ status: "approved" });
    const approved = await assetRow(asset.id);
    expect(approved.referenceStatus).toBe("approved");
    expect(approved.retentionClass).toBe("permanent");
    expect(approved.approvedAt).toEqual(NOW);
    expect(approved.approvedByUserId).toBe(reviewerUserId);
    expect(approved.expiresAt).toBeNull();
    expect(await reviewEvents(asset.id)).toEqual([
      {
        action: "library.reference.approved",
        metadata: {
          referenceStatus: { from: "candidate", to: "approved" },
          retentionClass: { from: "temporary", to: "permanent" },
        },
      },
    ]);
    const [job, delivery] = await Promise.all([
      db
        .select()
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, asset.id)),
      db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, IMAGE_REPRESENTATION_EVENT_TYPE)),
    ]);
    expect(job).toHaveLength(1);
    expect(job[0]).toMatchObject({
      assetId: asset.id,
      sourceChecksumSha256: CHECKSUM,
      status: "pending",
      retryGeneration: 0,
    });
    expect(delivery).toContainEqual(
      expect.objectContaining({
        eventType: IMAGE_REPRESENTATION_EVENT_TYPE,
        status: "pending",
        payload: expect.objectContaining({
          jobId: job[0]?.id,
          assetId: asset.id,
          sourceChecksumSha256: CHECKSUM,
          retryGeneration: 0,
        }),
      }),
    );
  });

  it("declines a candidate without granting approval facts or permanence", async () => {
    const { asset } = await seedCandidate();

    const result = await review.decide({
      assetId: asset.id,
      actorUserId: reviewerUserId,
      decision: "reject",
      decidedAt: NOW,
    });

    expect(result).toEqual({ status: "rejected" });
    const rejected = await assetRow(asset.id);
    expect(rejected.referenceStatus).toBe("rejected");
    expect(rejected.retentionClass).toBe("temporary");
    expect(rejected.approvedAt).toBeNull();
    expect(rejected.approvedByUserId).toBeNull();
    expect(await reviewEvents(asset.id)).toEqual([
      {
        action: "library.reference.rejected",
        metadata: {
          referenceStatus: { from: "candidate", to: "rejected" },
        },
      },
    ]);
  });

  it("does not decide the same candidate twice", async () => {
    const { asset } = await seedCandidate();
    const input = {
      assetId: asset.id,
      actorUserId: reviewerUserId,
      decision: "reject" as const,
      decidedAt: NOW,
    };

    expect(await review.decide(input)).toEqual({ status: "rejected" });
    expect(await review.decide(input)).toEqual({ status: "not-candidate" });
    expect(await reviewEvents(asset.id)).toHaveLength(1);
  });

  it("refuses approval after expiry has claimed the original", async () => {
    const { asset } = await seedCandidate();
    const claims = await uploads.claimExpired({
      claimId: claimId(),
      now: NOW,
      unconfirmedBefore: NOW,
      staleBefore: new Date(NOW.getTime() - 10 * 60_000),
      limit: 100,
    });
    expect(claims.some((claim) => claim.assetId === asset.id)).toBe(true);

    expect(
      await review.decide({
        assetId: asset.id,
        actorUserId: reviewerUserId,
        decision: "approve",
        decidedAt: NOW,
      }),
    ).toEqual({ status: "original-unavailable" });
    expect((await assetRow(asset.id)).referenceStatus).toBe("candidate");
  });

  it("keeps an approved original out of every later expiry claim", async () => {
    const { asset } = await seedCandidate();
    expect(
      await review.decide({
        assetId: asset.id,
        actorUserId: reviewerUserId,
        decision: "approve",
        decidedAt: NOW,
      }),
    ).toEqual({ status: "approved" });

    const claims = await uploads.claimExpired({
      claimId: claimId(),
      now: new Date(NOW.getTime() + 24 * 60 * 60_000),
      unconfirmedBefore: new Date(NOW.getTime() + 24 * 60 * 60_000),
      staleBefore: new Date(NOW.getTime() + 23 * 60 * 60_000),
      limit: 100,
    });

    expect(claims.some((claim) => claim.assetId === asset.id)).toBe(false);
  });

  it("keeps approval excluded after deletion until expiry completion recovers", async () => {
    const { asset } = await seedCandidate();
    let completionAttempts = 0;
    let releases = 0;
    let deletes = 0;
    const expiryDao: BlobUploadIntentDao = {
      ...uploads,
      async completeExpiration(input) {
        completionAttempts += 1;
        if (completionAttempts === 1) {
          throw new UploadExpiryPersistenceError({
            classification: "transient",
            operation: "complete-expiration",
            intentId: input.claim.id,
            message: "The deleted object outcome could not be committed.",
          });
        }
        return uploads.completeExpiration(input);
      },
      async releaseExpiration(input) {
        releases += 1;
        return uploads.releaseExpiration(input);
      },
    };
    const blob: BlobGateway = {
      issueUploadToken: async () => {
        throw new Error("not used by expiry");
      },
      createReadGrant: async () => {
        throw new Error("not used by expiry");
      },
      head: async () => {
        throw new Error("not used by expiry");
      },
      headIfExists: async () => {
        throw new Error("confirmed uploads do not need reconciliation");
      },
      delete: async () => {
        deletes += 1;
      },
      readBytes: async () => {
        throw new Error("not used by expiry");
      },
      writeBytes: async () => {
        throw new Error("not used by expiry");
      },
    };

    await expect(
      sweepExpiredUploads(expiryDao, blob, {
        now: NOW,
        claimId: claimId(),
        inProcessProviderRetries: 0,
      }),
    ).rejects.toThrow("The deleted object outcome could not be committed.");
    expect(deletes).toBe(1);
    expect(releases).toBe(0);
    expect(
      await review.decide({
        assetId: asset.id,
        actorUserId: reviewerUserId,
        decision: "approve",
        decidedAt: NOW,
      }),
    ).toEqual({ status: "original-unavailable" });

    const recoveredAt = new Date(
      NOW.getTime() + STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS + 1,
    );
    await expect(
      sweepExpiredUploads(expiryDao, blob, {
        now: recoveredAt,
        claimId: claimId(),
        inProcessProviderRetries: 0,
      }),
    ).resolves.toEqual({
      claimed: 1,
      deleted: 1,
      confirmedUploads: 1,
      reconciledUploads: 0,
      failed: 0,
    });
    expect(deletes).toBe(2);
    expect(completionAttempts).toBe(2);
    expect(
      await review.decide({
        assetId: asset.id,
        actorUserId: reviewerUserId,
        decision: "approve",
        decidedAt: recoveredAt,
      }),
    ).toEqual({ status: "original-unavailable" });
  });
});
