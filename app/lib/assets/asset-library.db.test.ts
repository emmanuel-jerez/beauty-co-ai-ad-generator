import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import {
  assetDerivatives,
  assetImageRepresentationJobs,
  assets,
  users,
} from "~/lib/db/schema";
import { CURRENT_IMAGE_REPRESENTATION } from "~/lib/openai/image-representation-policy";
import { derivativePathname } from "~/lib/storage/storage-paths";
import {
  sha256ChecksumSchema,
  type AssetDerivativeKind,
} from "~/schemas/asset";
import { imageRepresentationJobIdSchema } from "~/schemas/image-representation";

import { createAssetLibraryDao } from "./asset-library.server";
import type {
  ApprovedLibraryReference,
  LibraryReviewCandidate,
  UploadedAsset,
} from "./assets.types";

/**
 * The ingestion listing against a real Postgres, because everything worth
 * asserting about it is a database fact: the outer join to exactly the
 * thumbnail rendition, the ordering a polling page depends on, and above all
 * the scope — one person's uploads and no one else's. A mocked Drizzle would
 * only assert that this repository's own fake filters the way it was told to.
 */

const RESERVED_PREFIX = "db_test";
const OWNER_CLERK_ID = `${RESERVED_PREFIX}_library_owner_${randomUUID()}`;
const OTHER_CLERK_ID = `${RESERVED_PREFIX}_library_other_${randomUUID()}`;
const CHECKSUM = sha256ChecksumSchema.parse("b".repeat(64));

const db = getDatabase();
const dao = createAssetLibraryDao(db);

let ownerUserId = "";
let otherUserId = "";

async function createUser(clerkUserId: string): Promise<string> {
  const rows = await db
    .insert(users)
    .values({ clerkUserId, email: `${clerkUserId}@example.test` })
    .returning({ id: users.id });
  const row = rows[0];
  if (row === undefined) throw new Error(`expected a user for ${clerkUserId}`);
  return row.id;
}

interface AssetSeed {
  readonly createdByUserId: string;
  readonly originalFilename: string;
  readonly createdAt: Date;
  readonly ready?: boolean;
  readonly deletedAt?: Date;
}

async function seedAsset(seed: AssetSeed): Promise<string> {
  const isReady: boolean = seed.ready ?? false;
  const rows = await db
    .insert(assets)
    .values({
      createdByUserId: seed.createdByUserId,
      purpose: "library_reference",
      originalFilename: seed.originalFilename,
      contentType: "image/png",
      sizeInBytes: 4096,
      processingStatus: isReady ? "ready" : "quarantined",
      // `assets_ready_checksum_check`: nothing is ready without the checksum
      // of record, which is what makes "ready" mean processed.
      ...(isReady
        ? { checksumSha256: CHECKSUM, referenceStatus: "candidate" as const }
        : {}),
      ...(seed.deletedAt === undefined ? {} : { deletedAt: seed.deletedAt }),
      createdAt: seed.createdAt,
    })
    .returning({ id: assets.id });
  const row = rows[0];
  if (row === undefined) throw new Error("expected a seeded asset");
  return row.id;
}

async function seedDerivative(
  assetId: string,
  kind: AssetDerivativeKind,
): Promise<void> {
  await db.insert(assetDerivatives).values({
    assetId,
    kind,
    pathname: derivativePathname(assetId, kind, "image/webp"),
    contentType: "image/webp",
    pixelWidth: kind === "thumbnail" ? 400 : 1600,
    pixelHeight: kind === "thumbnail" ? 225 : 900,
    sizeInBytes: kind === "thumbnail" ? 8_000 : 120_000,
    checksumSha256: CHECKSUM,
  });
}

function listOwned(limit = 50): Promise<UploadedAsset[]> {
  return dao.listUploadedBy({ uploaderUserId: ownerUserId, limit });
}

beforeAll(async () => {
  ownerUserId = await createUser(OWNER_CLERK_ID);
  otherUserId = await createUser(OTHER_CLERK_ID);
});

afterAll(async () => {
  const actorIds: string[] = [ownerUserId, otherUserId];
  const seededAssetIds = db
    .select({ id: assets.id })
    .from(assets)
    .where(inArray(assets.createdByUserId, actorIds));
  // Enrichment jobs and derivatives restrict deletes on assets, and assets
  // restrict up to users, so children first.
  await db
    .delete(assetImageRepresentationJobs)
    .where(inArray(assetImageRepresentationJobs.assetId, seededAssetIds));
  await db
    .delete(assetDerivatives)
    .where(inArray(assetDerivatives.assetId, seededAssetIds));
  await db.delete(assets).where(inArray(assets.createdByUserId, actorIds));
  await db.delete(users).where(inArray(users.id, actorIds));
});

describe("listing a person's uploads", () => {
  it("returns them newest first with their lifecycle state", async () => {
    await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "older.png",
      createdAt: new Date("2026-08-20T10:00:00.000Z"),
    });
    await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "newer.png",
      createdAt: new Date("2026-08-22T10:00:00.000Z"),
    });

    const listed: UploadedAsset[] = await listOwned();

    expect(listed.map((asset) => asset.originalFilename)).toEqual([
      "newer.png",
      "older.png",
    ]);
    expect(listed[0]?.processingStatus).toBe("quarantined");
    expect(listed[0]?.thumbnail).toBeNull();
  });

  // Invariant 6 lives in the loader, but the query is what makes it true: who
  // may see whose candidates is part of the permission matrix product brief
  // §27.4 has not settled, so this view answers only "what did I upload".
  it("never returns someone else's upload", async () => {
    await seedAsset({
      createdByUserId: otherUserId,
      originalFilename: "not-mine.png",
      createdAt: new Date("2026-08-23T10:00:00.000Z"),
    });

    const listed: UploadedAsset[] = await listOwned();

    expect(
      listed.some((asset) => asset.originalFilename === "not-mine.png"),
    ).toBe(false);
  });

  // Removal is `deleted_at` rather than a delete, so that de-indexing and
  // reconciliation still have a row to read (invariant 4). It is not something
  // anyone is still waiting on.
  it("omits an asset that has been removed", async () => {
    await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "removed.png",
      createdAt: new Date("2026-08-24T10:00:00.000Z"),
      deletedAt: new Date("2026-08-24T11:00:00.000Z"),
    });

    const listed: UploadedAsset[] = await listOwned();

    expect(
      listed.some((asset) => asset.originalFilename === "removed.png"),
    ).toBe(false);
  });

  it("honours the ceiling it was given", async () => {
    expect(await listOwned(1)).toHaveLength(1);
  });
});

describe("joining the safe raster a list view needs", () => {
  it("attaches the thumbnail and ignores the full preview", async () => {
    const assetId: string = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "processed.png",
      createdAt: new Date("2026-08-25T10:00:00.000Z"),
      ready: true,
    });
    await seedDerivative(assetId, "preview");
    await seedDerivative(assetId, "thumbnail");

    const listed: UploadedAsset[] = await listOwned();
    const processed = listed.find((asset) => asset.id === assetId);

    // One row per asset even though two derivatives exist: the unique
    // (asset_id, kind) index is what keeps the outer join from fanning out.
    expect(listed.filter((asset) => asset.id === assetId)).toHaveLength(1);
    expect(processed?.thumbnail).toEqual({
      pathname: derivativePathname(assetId, "thumbnail", "image/webp"),
      contentType: "image/webp",
      pixelWidth: 400,
      pixelHeight: 225,
    });
  });

  it("reports no thumbnail for an asset that only has a full preview", async () => {
    const assetId: string = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "preview-only.png",
      createdAt: new Date("2026-08-26T10:00:00.000Z"),
      ready: true,
    });
    await seedDerivative(assetId, "preview");

    const listed: UploadedAsset[] = await listOwned();

    expect(listed.find((asset) => asset.id === assetId)?.thumbnail).toBeNull();
  });
});

describe("listing the governed Library", () => {
  it("lists candidates across uploaders in oldest-first review order", async () => {
    const olderId = await seedAsset({
      createdByUserId: otherUserId,
      originalFilename: "review-older.png",
      createdAt: new Date("2026-08-18T10:00:00.000Z"),
      ready: true,
    });
    const newerId = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "review-newer.png",
      createdAt: new Date("2026-08-19T10:00:00.000Z"),
      ready: true,
    });

    const listed: LibraryReviewCandidate[] = await dao.listReviewCandidates({
      limit: 50,
    });
    const relevant = listed.filter((asset) =>
      [olderId, newerId].includes(asset.id),
    );

    expect(relevant.map((asset) => asset.id)).toEqual([olderId, newerId]);
    expect(relevant[0]?.owner.email).toBe(`${OTHER_CLERK_ID}@example.test`);
  });

  it("lists only approved, present references by newest approval", async () => {
    const olderId = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "approved-older.png",
      createdAt: new Date("2026-08-20T10:00:00.000Z"),
      ready: true,
    });
    const newerId = await seedAsset({
      createdByUserId: otherUserId,
      originalFilename: "approved-newer.png",
      createdAt: new Date("2026-08-21T10:00:00.000Z"),
      ready: true,
    });
    await db
      .update(assets)
      .set({
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: new Date("2026-08-24T10:00:00.000Z"),
        approvedByUserId: ownerUserId,
      })
      .where(eq(assets.id, olderId));
    await db
      .update(assets)
      .set({
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: new Date("2026-08-25T10:00:00.000Z"),
        approvedByUserId: ownerUserId,
      })
      .where(eq(assets.id, newerId));
    await db.insert(assetImageRepresentationJobs).values({
      id: imageRepresentationJobIdSchema.parse(randomUUID()),
      assetId: newerId,
      kind: CURRENT_IMAGE_REPRESENTATION.kind,
      sourceChecksumSha256: CHECKSUM,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
      status: "failed",
      attemptCount: 1,
      lastAttemptAt: new Date("2026-08-25T11:00:00.000Z"),
      lastErrorCode: "provider_refusal",
    });

    const listed: ApprovedLibraryReference[] = await dao.listApprovedReferences(
      { limit: 50 },
    );
    const relevant = listed.filter((asset) =>
      [olderId, newerId].includes(asset.id),
    );

    expect(relevant.map((asset) => asset.id)).toEqual([newerId, olderId]);
    expect(relevant[0]?.owner.email).toBe(`${OTHER_CLERK_ID}@example.test`);
    expect(relevant[0]?.approvedAt).toEqual(
      new Date("2026-08-25T10:00:00.000Z"),
    );
    expect(relevant.map((asset) => asset.aiReadiness)).toEqual([
      "failed",
      "pending",
    ]);
  });

  it("omits removed and superseded references while keeping the replacement", async () => {
    const sourceId = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "superseded-library.png",
      createdAt: new Date("2026-08-20T12:00:00.000Z"),
      ready: true,
    });
    const removedId = await seedAsset({
      createdByUserId: ownerUserId,
      originalFilename: "removed-library.png",
      createdAt: new Date("2026-08-20T13:00:00.000Z"),
      ready: true,
    });
    const replacementId = await seedAsset({
      createdByUserId: otherUserId,
      originalFilename: "current-library.png",
      createdAt: new Date("2026-08-20T14:00:00.000Z"),
      ready: true,
    });
    const approvedAt = new Date("2026-08-25T12:00:00.000Z");
    await db
      .update(assets)
      .set({
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt,
        approvedByUserId: ownerUserId,
      })
      .where(inArray(assets.id, [sourceId, removedId, replacementId]));
    await db
      .update(assets)
      .set({
        referenceStatus: "superseded",
        supersededByAssetId: replacementId,
      })
      .where(eq(assets.id, sourceId));
    await db
      .update(assets)
      .set({ deletedAt: new Date("2026-08-26T12:00:00.000Z") })
      .where(eq(assets.id, removedId));

    const listed = await dao.listApprovedReferences({ limit: 50 });
    const relevantIds = listed
      .filter((asset) =>
        [sourceId, removedId, replacementId].includes(asset.id),
      )
      .map((asset) => asset.id);

    expect(relevantIds).toEqual([replacementId]);
  });
});
