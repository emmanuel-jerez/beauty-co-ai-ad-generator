import { randomUUID } from "node:crypto";

import { eq, inArray, like } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { expectConstraintViolation } from "../../../tests/db/constraint-violations";
import { quarantinePathname } from "../storage/storage-paths";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  derivativePathnameSchema,
  type DerivativePathname,
} from "~/schemas/storage";

import { getDatabase } from "./client.server";
import { assetDerivatives, assets, blobUploadIntents, users } from "./schema";
import type { Asset, NewAsset, User } from "./db.types";

/**
 * What this suite is for: proving that the constraints in
 * `app/lib/db/schema.ts` are enforced by Postgres and not merely described in
 * TypeScript, and that the driver can actually open a transaction. Both are
 * repository invariants (docs/AGENTS.md), and neither can be demonstrated
 * without a real database — which is why these tests live outside the unit
 * suite and run only through `pnpm test:db`.
 *
 * Every identifier this file writes starts with the reserved `db_test` prefix.
 * Real rows carry Clerk identifiers (`user_…`), so the two namespaces cannot
 * overlap, and `scripts/db-test-sweep.ts` clears the reserved one before each
 * run in case a previous run was killed mid-test.
 */
const RESERVED_PREFIX = "db_test";

/** Matches the reserved prefix; `\_` keeps `_` literal for LIKE. */
const RESERVED_PATTERN = "db\\_test%";

const db = getDatabase();

function reservedId(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

function firstRow<T>(rows: readonly T[], what: string): T {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`expected the database to return a ${what} row`);
  }
  return row;
}

async function insertUser(label: string): Promise<User> {
  const id = reservedId(label);
  const rows = await db
    .insert(users)
    .values({ clerkUserId: id, email: `${id}@example.test` })
    .returning();
  return firstRow(rows, "user");
}

/** A lowercase hex SHA-256 stand-in the checksum constraints accept. */
const DIGEST = sha256ChecksumSchema.parse("ab".repeat(32));

function derivative(value: string): DerivativePathname {
  return derivativePathnameSchema.parse(value);
}

async function insertAsset(
  createdByUserId: string,
  overrides: Partial<NewAsset> = {},
): Promise<Asset> {
  const rows = await db
    .insert(assets)
    .values({
      createdByUserId,
      purpose: "library_reference",
      originalFilename: "db-test-reference.png",
      contentType: "image/png",
      ...overrides,
    })
    .returning();
  return firstRow(rows, "asset");
}

/** Insert overrides that satisfy every cross-column CHECK a ready asset hits. */
const READY: Partial<NewAsset> = {
  processingStatus: "ready",
  checksumSha256: DIGEST,
};

function approvedBy(userId: string): Partial<NewAsset> {
  return {
    ...READY,
    referenceStatus: "approved",
    retentionClass: "permanent",
    approvedAt: new Date(),
    approvedByUserId: userId,
  };
}

// Suites clean up after themselves; the sweep exists for the runs that never
// reach this hook. Children first, mirroring scripts/db-test-sweep.ts: the
// restricting foreign keys chain derivatives → assets → users, with intents
// hanging off both.
afterAll(async () => {
  const testUsers = db
    .select({ id: users.id })
    .from(users)
    .where(like(users.clerkUserId, RESERVED_PATTERN));

  await db
    .delete(assetDerivatives)
    .where(
      inArray(
        assetDerivatives.assetId,
        db
          .select({ id: assets.id })
          .from(assets)
          .where(inArray(assets.createdByUserId, testUsers)),
      ),
    );
  await db
    .delete(blobUploadIntents)
    .where(inArray(blobUploadIntents.actorUserId, testUsers));
  await db.delete(assets).where(inArray(assets.createdByUserId, testUsers));
  await db.delete(users).where(like(users.clerkUserId, RESERVED_PATTERN));
});

describe("users", () => {
  it("refuses a second row for one Clerk user", async () => {
    const clerkUserId = reservedId("dup-user");
    await db
      .insert(users)
      .values({ clerkUserId, email: `${clerkUserId}@example.test` });

    await expectConstraintViolation(
      () =>
        db
          .insert(users)
          .values({ clerkUserId, email: `other-${clerkUserId}@example.test` }),
      "uq_users_clerk_user_id",
    );
  });

  it("refuses two people sharing an email address", async () => {
    const email = `${reservedId("dup-email")}@example.test`;
    await db
      .insert(users)
      .values({ clerkUserId: reservedId("dup-email-a"), email });

    await expectConstraintViolation(
      () =>
        db
          .insert(users)
          .values({ clerkUserId: reservedId("dup-email-b"), email }),
      "uq_users_email",
    );
  });

  it("refuses an email that is not stored normalized", async () => {
    const id = reservedId("mixed-case");
    await expectConstraintViolation(
      () =>
        db
          .insert(users)
          .values({ clerkUserId: id, email: `${id}@Example.test` }),
      "users_email_check",
    );
  });

  it("refuses a value that is not an email address", async () => {
    const id = reservedId("not-email");
    await expectConstraintViolation(
      () => db.insert(users).values({ clerkUserId: id, email: id }),
      "users_email_check",
    );
  });

  it("refuses a blank Clerk identifier", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(users).values({
          clerkUserId: "   ",
          email: `${reservedId("blank-id")}@example.test`,
        }),
      "users_clerk_user_id_check",
    );
  });

  it("refuses a blank display name while allowing none at all", async () => {
    const absent = await insertUser("no-display-name");
    expect(absent.displayName).toBeNull();

    const id = reservedId("blank-display-name");
    await expectConstraintViolation(
      () =>
        db.insert(users).values({
          clerkUserId: id,
          email: `${id}@example.test`,
          displayName: "",
        }),
      "users_display_name_check",
    );
  });

  // Scoped to updates the ORM issues, which is all `$onUpdate` covers: a
  // hand-run UPDATE leaves the column stale by design (see schema.ts).
  it("stamps updated_at from the database clock on an ORM update", async () => {
    const user = await insertUser("touch");

    await db
      .update(users)
      .set({ displayName: "Renamed" })
      .where(eq(users.id, user.id));
    const after = firstRow(
      await db.select().from(users).where(eq(users.id, user.id)),
      "user",
    );

    expect(after.updatedAt.getTime()).toBeGreaterThan(user.createdAt.getTime());
  });
});

/**
 * Invariant 12: the driver is transaction-capable from day one. These two tests
 * are the ones that would fail on Neon's HTTP driver, which is why they are here
 * rather than left to the outbox work that depends on them.
 *
 * Identity synchronization no longer needs a transaction — it is one upsert
 * since the organization model was dropped — so these exercise the capability
 * directly rather than through it. The capability is still load-bearing:
 * invariant 9 commits a business write and its outbox event together.
 */
describe("transactions", () => {
  it("commits a write as one unit", async () => {
    const clerkUserId = reservedId("tx-commit");

    await db.transaction(async (tx) => {
      await tx
        .insert(users)
        .values({ clerkUserId, email: `${clerkUserId}@example.test` });
    });

    expect(
      await db.select().from(users).where(eq(users.clerkUserId, clerkUserId)),
    ).toHaveLength(1);
  });

  it("leaves nothing behind when the transaction throws", async () => {
    const clerkUserId = reservedId("tx-rollback");

    await expect(
      db.transaction(async (tx) => {
        await tx
          .insert(users)
          .values({ clerkUserId, email: `${clerkUserId}@example.test` });
        throw new Error("deliberate failure inside the transaction");
      }),
    ).rejects.toThrow(/deliberate failure inside the transaction/);

    expect(
      await db.select().from(users).where(eq(users.clerkUserId, clerkUserId)),
    ).toHaveLength(0);
  });
});

describe("assets", () => {
  it("round-trips the §10 lifecycle from uploading to ready", async () => {
    const user = await insertUser("asset-lifecycle");
    const asset = await insertAsset(user.id);

    // Born untrusted, unreviewed, and temporary — every escalation from here
    // is an explicit write, never a default.
    expect(asset.processingStatus).toBe("uploading");
    expect(asset.referenceStatus).toBe("none");
    expect(asset.retentionClass).toBe("temporary");
    expect(asset.checksumSha256).toBeNull();

    await db
      .update(assets)
      .set({ processingStatus: "quarantined", sizeInBytes: 1_024 })
      .where(eq(assets.id, asset.id));
    await db
      .update(assets)
      .set({ processingStatus: "processing" })
      .where(eq(assets.id, asset.id));
    await db
      .update(assets)
      .set({
        processingStatus: "ready",
        checksumSha256: DIGEST,
        pixelWidth: 640,
        pixelHeight: 480,
      })
      .where(eq(assets.id, asset.id));

    const ready = firstRow(
      await db.select().from(assets).where(eq(assets.id, asset.id)),
      "asset",
    );
    expect(ready.processingStatus).toBe("ready");
    expect(ready.checksumSha256).toBe(DIGEST);
    expect(ready.pixelWidth).toBe(640);
  });

  it("records a rejection only together with its reason", async () => {
    const user = await insertUser("asset-rejection");
    const asset = await insertAsset(user.id);

    await expectConstraintViolation(
      () =>
        db
          .update(assets)
          .set({ processingStatus: "rejected" })
          .where(eq(assets.id, asset.id)),
      "assets_processing_rejection_check",
    );

    await db
      .update(assets)
      .set({
        processingStatus: "rejected",
        processingRejectionReason: "sharp could not decode the file",
      })
      .where(eq(assets.id, asset.id));

    const rejected = firstRow(
      await db.select().from(assets).where(eq(assets.id, asset.id)),
      "asset",
    );
    expect(rejected.processingRejectionReason).toBe(
      "sharp could not decode the file",
    );
  });

  it("refuses ready without the checksum of record", async () => {
    const user = await insertUser("asset-no-checksum");

    await expectConstraintViolation(
      () => insertAsset(user.id, { processingStatus: "ready" }),
      "assets_ready_checksum_check",
    );
  });

  it("refuses a checksum that is not lowercase hex SHA-256", async () => {
    const user = await insertUser("asset-bad-checksum");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          // @ts-expect-error — this database test deliberately crosses the type guard.
          checksumSha256: DIGEST.toUpperCase(),
        }),
      "assets_checksum_sha256_check",
    );
  });

  it("refuses a Library candidate that is not ready", async () => {
    const user = await insertUser("asset-early-candidate");

    await expectConstraintViolation(
      () => insertAsset(user.id, { referenceStatus: "candidate" }),
      "assets_reference_ready_check",
    );
  });

  it("refuses an approval that names no approver", async () => {
    const user = await insertUser("asset-anonymous-approval");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          ...READY,
          referenceStatus: "approved",
          retentionClass: "permanent",
          approvedAt: new Date(),
        }),
      "assets_approval_pair_check",
    );
  });

  it("refuses an approved reference that was never stamped approved", async () => {
    const user = await insertUser("asset-unstamped-approval");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          ...READY,
          referenceStatus: "approved",
          retentionClass: "permanent",
        }),
      "assets_reference_approval_check",
    );
  });

  it("refuses an approved reference left temporary", async () => {
    const user = await insertUser("asset-temporary-approval");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          ...READY,
          referenceStatus: "approved",
          approvedAt: new Date(),
          approvedByUserId: user.id,
        }),
      "assets_approved_permanent_check",
    );
  });

  it("refuses permanence without an approval", async () => {
    const user = await insertUser("asset-unapproved-permanence");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          ...READY,
          referenceStatus: "candidate",
          retentionClass: "permanent",
        }),
      "assets_permanent_approved_check",
    );
  });

  it("refuses an expiry date on a permanent asset", async () => {
    const user = await insertUser("asset-permanent-expiry");

    await expectConstraintViolation(
      () =>
        insertAsset(user.id, {
          ...READY,
          referenceStatus: "approved",
          retentionClass: "permanent",
          approvedAt: new Date(),
          approvedByUserId: user.id,
          expiresAt: new Date(),
        }),
      "assets_permanent_expiry_check",
    );
  });

  it("admits a ready candidate with the full approval facts", async () => {
    const uploader = await insertUser("asset-approval-uploader");
    const approver = await insertUser("asset-approval-approver");
    const asset = await insertAsset(uploader.id, READY);

    await db
      .update(assets)
      .set({ referenceStatus: "candidate" })
      .where(eq(assets.id, asset.id));
    await db
      .update(assets)
      .set({
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: new Date(),
        approvedByUserId: approver.id,
      })
      .where(eq(assets.id, asset.id));

    const approved = firstRow(
      await db.select().from(assets).where(eq(assets.id, asset.id)),
      "asset",
    );
    expect(approved.referenceStatus).toBe("approved");
    expect(approved.retentionClass).toBe("permanent");
    expect(approved.approvedByUserId).toBe(approver.id);
    expect(approved.approvedAt).not.toBeNull();
  });

  it("requires every superseded reference to identify its replacement", async () => {
    const user = await insertUser("asset-supersession-lineage");
    const source = await insertAsset(user.id, approvedBy(user.id));

    await expectConstraintViolation(
      () =>
        db
          .update(assets)
          .set({ referenceStatus: "superseded" })
          .where(eq(assets.id, source.id)),
      "assets_superseded_replacement_check",
    );
  });

  it("stores valid replacement lineage and refuses self-supersession", async () => {
    const user = await insertUser("asset-supersession-target");
    const source = await insertAsset(user.id, approvedBy(user.id));
    const replacement = await insertAsset(user.id, approvedBy(user.id));

    await expectConstraintViolation(
      () =>
        db
          .update(assets)
          .set({
            referenceStatus: "superseded",
            supersededByAssetId: source.id,
          })
          .where(eq(assets.id, source.id)),
      "assets_superseded_not_self_check",
    );

    await db
      .update(assets)
      .set({
        referenceStatus: "superseded",
        supersededByAssetId: replacement.id,
      })
      .where(eq(assets.id, source.id));

    expect(
      firstRow(
        await db.select().from(assets).where(eq(assets.id, source.id)),
        "superseded asset",
      ),
    ).toMatchObject({
      referenceStatus: "superseded",
      supersededByAssetId: replacement.id,
    });
    await expectConstraintViolation(
      () => db.delete(assets).where(eq(assets.id, replacement.id)),
      "fk_assets_superseded_by_asset_id",
    );
  });
});

describe("asset_derivatives", () => {
  async function insertReadyAsset(label: string): Promise<Asset> {
    const user = await insertUser(label);
    return insertAsset(user.id, READY);
  }

  it("stores one safe raster per kind and refuses a second", async () => {
    const asset = await insertReadyAsset("derivative-kinds");

    await db.insert(assetDerivatives).values({
      assetId: asset.id,
      kind: "preview",
      pathname: derivative(`previews/${asset.id}/preview.webp`),
      contentType: "image/webp",
      pixelWidth: 640,
      pixelHeight: 480,
      sizeInBytes: 2_048,
      checksumSha256: DIGEST,
    });

    await expectConstraintViolation(
      () =>
        db.insert(assetDerivatives).values({
          assetId: asset.id,
          kind: "preview",
          pathname: derivative(`previews/${asset.id}/preview.jpg`),
          contentType: "image/jpeg",
          pixelWidth: 640,
          pixelHeight: 480,
          sizeInBytes: 2_048,
          checksumSha256: DIGEST,
        }),
      "uq_asset_derivatives_asset_kind",
    );
  });

  it("refuses a pathname outside the asset's own previews prefix", async () => {
    const asset = await insertReadyAsset("derivative-foreign-path");

    await expectConstraintViolation(
      () =>
        db.insert(assetDerivatives).values({
          assetId: asset.id,
          kind: "preview",
          // Another (random) asset's prefix: the layout check compares the
          // pathname against this row's own asset_id, not against the shape.
          pathname: derivative(`previews/${randomUUID()}/preview.webp`),
          contentType: "image/webp",
          pixelWidth: 640,
          pixelHeight: 480,
          sizeInBytes: 2_048,
          checksumSha256: DIGEST,
        }),
      "asset_derivatives_pathname_check",
    );
  });

  it("refuses a pathname that is not named by its kind", async () => {
    const asset = await insertReadyAsset("derivative-misnamed");

    await expectConstraintViolation(
      () =>
        db.insert(assetDerivatives).values({
          assetId: asset.id,
          kind: "thumbnail",
          pathname: derivative(`previews/${asset.id}/original.webp`),
          contentType: "image/webp",
          pixelWidth: 64,
          pixelHeight: 48,
          sizeInBytes: 256,
          checksumSha256: DIGEST,
        }),
      "asset_derivatives_pathname_check",
    );
  });

  it("refuses to delete an asset that still has derivatives", async () => {
    const asset = await insertReadyAsset("derivative-orphan-guard");
    await db.insert(assetDerivatives).values({
      assetId: asset.id,
      kind: "thumbnail",
      pathname: derivative(`previews/${asset.id}/thumbnail.webp`),
      contentType: "image/webp",
      pixelWidth: 64,
      pixelHeight: 48,
      sizeInBytes: 256,
      checksumSha256: DIGEST,
    });

    await expectConstraintViolation(
      () => db.delete(assets).where(eq(assets.id, asset.id)),
      "fk_asset_derivatives_asset_id",
    );
  });
});

describe("blob upload intent asset linkage", () => {
  it("links an intent to its asset from birth, and only one", async () => {
    const user = await insertUser("intent-linkage");
    const asset = await insertAsset(user.id);
    const inHalfAnHour = new Date(Date.now() + 30 * 60 * 1_000);

    await db.insert(blobUploadIntents).values({
      actorUserId: user.id,
      assetId: asset.id,
      pathname: quarantinePathname(asset.id, asset.contentType),
      contentType: asset.contentType,
      maximumSizeInBytes: 1_024,
      expiresAt: inHalfAnHour,
    });

    await expectConstraintViolation(
      () =>
        db.insert(blobUploadIntents).values({
          actorUserId: user.id,
          assetId: asset.id,
          // A fresh server-generated pathname, so only the asset linkage —
          // not the pathname reservation — can be what rejects this.
          pathname: quarantinePathname(randomUUID(), asset.contentType),
          contentType: asset.contentType,
          maximumSizeInBytes: 1_024,
          expiresAt: inHalfAnHour,
        }),
      "uq_blob_upload_intents_asset_id",
    );
  });
});
