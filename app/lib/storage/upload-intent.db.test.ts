import { randomUUID } from "node:crypto";

import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectConstraintViolation } from "../../../tests/db/constraint-violations";
import { auditEvents } from "~/lib/db/schema";
import { getDatabase } from "~/lib/db/client.server";
import {
  assets,
  blobUploadIntents,
  outboxEvents,
  users,
} from "~/lib/db/schema";
import type { HeadBlobResult } from "@vercel/blob";
import type { Asset, OutboxEvent } from "~/lib/db/db.types";
import {
  outboxEventTypeSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";
import {
  quarantinePathnameSchema,
  uploadExpirationClaimIdSchema,
  type QuarantinePathname,
  type UploadExpirationClaimId,
} from "~/schemas/storage";

import { STORAGE_UPLOAD_CALLBACK_GRACE_MS } from "./storage-policy";
import type { PreparedUploadIntent } from "./storage.types";
import { createBlobUploadIntentDao } from "./upload-intent.server";

const RESERVED_PREFIX = "db_test";
const ACTOR_CLERK_ID = `${RESERVED_PREFIX}_storage_${randomUUID()}`;
// Overridden so every idempotency key this suite writes stays inside the
// reserved namespace the sweep can clear (scripts/db-test-sweep.ts) and the
// development deployment's real dispatcher never treats one as product work.
const PROCESSING_EVENT_TYPE = outboxEventTypeSchema.parse(
  `${RESERVED_PREFIX}.asset.processing.requested`,
);
const ORIGINAL_FILENAME = "db-test-brand-shot.png";
const NOW = new Date("2026-08-20T12:00:00.000Z");

const db = getDatabase();
const dao = createBlobUploadIntentDao(db, {
  processingEventType: PROCESSING_EVENT_TYPE,
});

let actorUserId = "";

function assetId(): string {
  return randomUUID();
}

function newClaimId(): UploadExpirationClaimId {
  return uploadExpirationClaimIdSchema.parse(randomUUID());
}

async function createIntent(
  expiresAt: Date = new Date(NOW.getTime() + 60_000),
): Promise<PreparedUploadIntent> {
  return dao.create({
    actorUserId,
    purpose: "library_reference",
    originalFilename: ORIGINAL_FILENAME,
    contentType: "image/png",
    maximumSizeInBytes: 1024,
    expiresAt,
  });
}

function storedBlob(pathname: QuarantinePathname): HeadBlobResult {
  return {
    url: "https://store.private.blob.vercel-storage.com/object",
    downloadUrl:
      "https://store.private.blob.vercel-storage.com/object?download=1",
    pathname,
    size: 512,
    uploadedAt: NOW,
    contentType: "image/png",
    contentDisposition: "inline",
    cacheControl: "public, max-age=60",
    etag: `etag-${pathname}`,
  };
}

async function assetRow(id: string): Promise<Asset> {
  const rows = await db.select().from(assets).where(eq(assets.id, id));
  const row = rows[0];
  if (row === undefined) throw new Error(`expected asset ${id}`);
  return row;
}

async function processingEvents(id: string): Promise<OutboxEvent[]> {
  return db
    .select()
    .from(outboxEvents)
    .where(
      eq(
        outboxEvents.idempotencyKey,
        outboxIdempotencyKeySchema.parse(`${PROCESSING_EVENT_TYPE}:${id}`),
      ),
    );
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
  if (actor === undefined) throw new Error("expected a storage test actor");
  actorUserId = actor.id;
});

afterAll(async () => {
  const reservedIntentIds = db
    .select({ id: sql<string>`${blobUploadIntents.id}::text` })
    .from(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, actorUserId));
  const reservedAssetIds = db
    .select({ id: sql<string>`${assets.id}::text` })
    .from(assets)
    .where(eq(assets.createdByUserId, actorUserId));
  await db
    .delete(auditEvents)
    .where(
      or(
        eq(auditEvents.actorUserId, actorUserId),
        inArray(auditEvents.targetId, reservedIntentIds),
        inArray(auditEvents.targetId, reservedAssetIds),
      ),
    );
  await db
    .delete(outboxEvents)
    .where(like(outboxEvents.idempotencyKey, `${PROCESSING_EVENT_TYPE}:%`));
  // Intents restrict deletes on assets, and both restrict up to users.
  await db
    .delete(blobUploadIntents)
    .where(eq(blobUploadIntents.actorUserId, actorUserId));
  await db.delete(assets).where(eq(assets.createdByUserId, actorUserId));
  await db.delete(users).where(eq(users.id, actorUserId));
});

describe("server-created Blob upload intents", () => {
  it("creates the pathname and its audit event in one transaction", async () => {
    const { intent, asset } = await createIntent();

    expect(intent.pathname).toBe(`quarantine/${asset.id}/original.png`);
    const events = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, intent.id),
          eq(auditEvents.action, "storage.upload.prepared"),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.actorUserId).toBe(actorUserId);
  });

  it("creates the declared asset with the intent, linked from birth", async () => {
    const { intent, asset } = await createIntent();

    expect(intent.assetId).toBe(asset.id);
    expect(asset.createdByUserId).toBe(actorUserId);
    expect(asset.purpose).toBe("library_reference");
    expect(asset.originalFilename).toBe(ORIGINAL_FILENAME);
    expect(asset.contentType).toBe("image/png");
    expect(asset.processingStatus).toBe("uploading");
    expect(asset.referenceStatus).toBe("none");
    expect(asset.retentionClass).toBe("temporary");

    const events = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, asset.id),
          eq(auditEvents.action, "asset.created"),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.actorUserId).toBe(actorUserId);
    expect(events[0]?.metadata).toEqual({
      purpose: "library_reference",
      originalFilename: ORIGINAL_FILENAME,
      contentType: "image/png",
    });
  });

  it("signs only the recorded owner and exact pathname before expiry", async () => {
    const { intent } = await createIntent();
    const valid = {
      id: intent.id,
      actorUserId,
      pathname: intent.pathname,
      now: NOW,
    };

    expect(await dao.findSignable(valid)).not.toBeNull();
    expect(
      await dao.findSignable({ ...valid, actorUserId: randomUUID() }),
    ).toBeNull();
    expect(
      await dao.findSignable({
        ...valid,
        pathname: quarantinePathnameSchema.parse(`${intent.pathname}-other`),
      }),
    ).toBeNull();
    expect(await dao.markAuthorized(valid)).toBe(true);
  });

  it("records one completion when Vercel retries the callback", async () => {
    const { intent } = await createIntent();
    const input = {
      id: intent.id,
      pathname: intent.pathname,
      blob: storedBlob(intent.pathname),
      now: NOW,
      quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
    };

    expect(await dao.completeUpload(input)).toBe("recorded");
    expect(await dao.completeUpload(input)).toBe("duplicate");

    const events = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, intent.id),
          eq(auditEvents.action, "storage.upload.quarantined"),
        ),
      );
    expect(events).toHaveLength(1);
  });

  it("quarantines the asset and enqueues one processing event with completion", async () => {
    const { intent, asset } = await createIntent();
    const input = {
      id: intent.id,
      pathname: intent.pathname,
      blob: storedBlob(intent.pathname),
      now: NOW,
      quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
    };

    expect(await dao.completeUpload(input)).toBe("recorded");
    expect(await dao.completeUpload(input)).toBe("duplicate");

    const quarantined = await assetRow(asset.id);
    expect(quarantined.processingStatus).toBe("quarantined");
    expect(quarantined.sizeInBytes).toBe(512);

    const enqueued = await processingEvents(asset.id);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.eventType).toBe(PROCESSING_EVENT_TYPE);
    expect(enqueued[0]?.status).toBe("pending");
    expect(enqueued[0]?.payload).toEqual({ assetId: asset.id });

    const transitions = await db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, asset.id),
          eq(auditEvents.action, "asset.quarantined"),
        ),
      );
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.metadata).toEqual({
      from: "uploading",
      to: "quarantined",
      size: 512,
    });
  });

  it("completes an intent that predates the asset domain without inventing one", async () => {
    const legacyPathAsset = assetId();
    const rows = await db
      .insert(blobUploadIntents)
      .values({
        actorUserId,
        pathname: quarantinePathnameSchema.parse(
          `quarantine/${legacyPathAsset}/original.png`,
        ),
        contentType: "image/png",
        maximumSizeInBytes: 1024,
        expiresAt: new Date(NOW.getTime() + 60_000),
      })
      .returning();
    const legacy = rows[0];
    if (legacy === undefined) throw new Error("expected a legacy intent");

    await expect(
      dao.completeUpload({
        id: legacy.id,
        pathname: legacy.pathname,
        blob: storedBlob(legacy.pathname),
        now: NOW,
        quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
      }),
    ).resolves.toBe("recorded");
    expect(await processingEvents(legacyPathAsset)).toHaveLength(0);
  });

  it("keeps an expired grant out of cleanup while its callback is in flight", async () => {
    const { intent } = await createIntent(new Date(NOW.getTime() - 1_000));
    const claims = await dao.claimExpired({
      claimId: newClaimId(),
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 100,
    });

    expect(claims.some((claim) => claim.id === intent.id)).toBe(false);
    await expect(
      dao.completeUpload({
        id: intent.id,
        pathname: intent.pathname,
        blob: storedBlob(intent.pathname),
        now: NOW,
        quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
      }),
    ).resolves.toBe("recorded");
  });

  it("serializes both callback and expiry-claim orderings without losing an upload", async () => {
    const expiredAt = new Date(
      NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS - 1_000,
    );
    const callbackFirst = await createIntent(expiredAt);
    const callbackInput = {
      id: callbackFirst.intent.id,
      pathname: callbackFirst.intent.pathname,
      blob: storedBlob(callbackFirst.intent.pathname),
      now: NOW,
      quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
    };

    expect(await dao.completeUpload(callbackInput)).toBe("recorded");
    const afterCallback = await dao.claimExpired({
      claimId: newClaimId(),
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 100,
    });
    expect(
      afterCallback.some((claim) => claim.id === callbackFirst.intent.id),
    ).toBe(false);

    const claimFirst = await createIntent(expiredAt);
    const claimId = newClaimId();
    const claimed = await dao.claimExpired({
      claimId,
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 100,
    });
    const claim = claimed.find(
      (candidate) => candidate.id === claimFirst.intent.id,
    );
    if (claim === undefined) throw new Error("expected the late upload claim");
    expect(claim.assetId).toBe(claimFirst.asset.id);
    const blob = storedBlob(claim.pathname);

    expect(
      await dao.reconcileClaimedUpload({
        claim,
        blob,
        now: NOW,
        quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
      }),
    ).toBe("recorded");
    expect(
      await dao.completeUpload({
        id: claimFirst.intent.id,
        pathname: claimFirst.intent.pathname,
        blob,
        now: NOW,
        quarantineExpiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1_000),
      }),
    ).toBe("duplicate");

    // A reconciled late upload is a completed upload: the asset is handed to
    // processing exactly as if the callback had won the race.
    const reconciled = await assetRow(claimFirst.asset.id);
    expect(reconciled.processingStatus).toBe("quarantined");
    expect(await processingEvents(claimFirst.asset.id)).toHaveLength(1);
  });

  it("gives an expired intent to only one concurrent sweep", async () => {
    const { intent } = await createIntent(
      new Date(NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS - 1_000),
    );
    const [first, second] = await Promise.all([
      dao.claimExpired({
        claimId: newClaimId(),
        now: NOW,
        unconfirmedBefore: new Date(
          NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
        ),
        staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
        limit: 1,
      }),
      dao.claimExpired({
        claimId: newClaimId(),
        now: NOW,
        unconfirmedBefore: new Date(
          NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
        ),
        staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
        limit: 1,
      }),
    ]);

    const mine = [...first, ...second].filter(
      (claim) => claim.id === intent.id,
    );
    expect(mine).toHaveLength(1);
  });

  it("finishes and audits expiry only for the worker holding its UUID claim", async () => {
    const { intent } = await createIntent(
      new Date(NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS - 1_000),
    );
    const claimId = newClaimId();
    const claims = await dao.claimExpired({
      claimId,
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 10,
    });
    const claim = claims.find((candidate) => candidate.id === intent.id);
    if (claim === undefined) throw new Error("expected the intent claim");

    expect(
      await dao.completeExpiration({
        claim: { ...claim, claimId: newClaimId() },
        now: NOW,
      }),
    ).toBe(false);
    expect(await dao.completeExpiration({ claim, now: NOW })).toBe(true);

    const deletionEvents = await db
      .select({
        actorKind: auditEvents.actorKind,
        metadata: auditEvents.metadata,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, intent.id),
          eq(auditEvents.action, "storage.quarantine.deleted"),
        ),
      );
    expect(deletionEvents).toEqual([
      {
        actorKind: "system",
        metadata: {
          pathname: intent.pathname,
          uploadConfirmed: false,
        },
      },
    ]);
  });

  it("rejects the asset when its upload is abandoned, with the reason recorded", async () => {
    const { asset } = await createIntent(
      new Date(NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS - 1_000),
    );
    const claims = await dao.claimExpired({
      claimId: newClaimId(),
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 100,
    });
    const claim = claims.find((candidate) => candidate.assetId === asset.id);
    if (claim === undefined) throw new Error("expected the abandoned claim");

    expect(await dao.completeExpiration({ claim, now: NOW })).toBe(true);

    const rejected = await assetRow(asset.id);
    expect(rejected.processingStatus).toBe("rejected");
    expect(rejected.processingRejectionReason).toBe(
      "The upload was never completed before its authorization expired.",
    );
    expect(await processingEvents(asset.id)).toHaveLength(0);

    const rejections = await db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, asset.id),
          eq(auditEvents.action, "asset.rejected"),
        ),
      );
    expect(rejections).toHaveLength(1);
    expect(rejections[0]?.metadata).toMatchObject({
      from: "uploading",
      to: "rejected",
    });
  });

  it("rejects the quarantined asset when its quarantine window expires", async () => {
    const { intent, asset } = await createIntent();

    expect(
      await dao.completeUpload({
        id: intent.id,
        pathname: intent.pathname,
        blob: storedBlob(intent.pathname),
        now: NOW,
        // The quarantine ceiling is already in the past, as if processing
        // never consumed the asset before the TTL ran out.
        quarantineExpiresAt: new Date(NOW.getTime() - 1_000),
      }),
    ).toBe("recorded");

    const claims = await dao.claimExpired({
      claimId: newClaimId(),
      now: NOW,
      unconfirmedBefore: new Date(
        NOW.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(NOW.getTime() - 10 * 60 * 1_000),
      limit: 100,
    });
    const claim = claims.find((candidate) => candidate.assetId === asset.id);
    if (claim === undefined) throw new Error("expected the quarantine claim");

    expect(await dao.completeExpiration({ claim, now: NOW })).toBe(true);

    const rejected = await assetRow(asset.id);
    expect(rejected.processingStatus).toBe("rejected");
    expect(rejected.processingRejectionReason).toBe(
      "The quarantine window expired before processing completed.",
    );

    const rejections = await db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, asset.id),
          eq(auditEvents.action, "asset.rejected"),
        ),
      );
    expect(rejections).toHaveLength(1);
    expect(rejections[0]?.metadata).toMatchObject({
      from: "quarantined",
      to: "rejected",
    });
  });
});

describe("blob_upload_intents constraints", () => {
  it("rejects a pathname outside the quarantine layout", async () => {
    await expectConstraintViolation(
      () =>
        // @ts-expect-error — this database test deliberately crosses the type guard.
        db.insert(blobUploadIntents).values({
          actorUserId,
          pathname: "client/chosen/path.png",
          contentType: "image/png",
          maximumSizeInBytes: 1024,
          expiresAt: new Date(NOW.getTime() + 60_000),
        }),
      "blob_upload_intents_pathname_check",
    );
  });

  it("rejects a non-positive upload limit", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(blobUploadIntents).values({
          actorUserId,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${assetId()}/original.png`,
          ),
          contentType: "image/png",
          maximumSizeInBytes: 0,
          expiresAt: new Date(NOW.getTime() + 60_000),
        }),
      "blob_upload_intents_maximum_size_check",
    );
  });

  it("requires an expiry claim id and timestamp together", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(blobUploadIntents).values({
          actorUserId,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${assetId()}/original.png`,
          ),
          contentType: "image/png",
          maximumSizeInBytes: 1024,
          expiresAt: new Date(NOW.getTime() + 60_000),
          expirationClaimId: newClaimId(),
        }),
      "blob_upload_intents_expiration_claim_check",
    );
  });

  it("requires uploaded metadata to be entirely present or absent", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(blobUploadIntents).values({
          actorUserId,
          pathname: quarantinePathnameSchema.parse(
            `quarantine/${assetId()}/original.png`,
          ),
          contentType: "image/png",
          maximumSizeInBytes: 1024,
          expiresAt: new Date(NOW.getTime() + 60_000),
          uploadedAt: NOW,
          etag: "etag-without-size",
        }),
      "blob_upload_intents_uploaded_blob_check",
    );
  });

  it("allows one upload intent per asset", async () => {
    const { intent, asset } = await createIntent();

    await expectConstraintViolation(
      () =>
        db.insert(blobUploadIntents).values({
          actorUserId,
          assetId: asset.id,
          pathname: quarantinePathnameSchema.parse(
            intent.pathname.replace("original.png", "original.webp"),
          ),
          contentType: "image/webp",
          maximumSizeInBytes: 1024,
          expiresAt: new Date(NOW.getTime() + 60_000),
        }),
      "uq_blob_upload_intents_asset_id",
    );
  });
});
