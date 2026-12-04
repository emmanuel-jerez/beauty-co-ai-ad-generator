import { randomUUID } from "node:crypto";

import { and, eq, inArray, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import type { Asset } from "~/lib/db/db.types";
import { assets, auditEvents, outboxEvents, users } from "~/lib/db/schema";
import { sha256ChecksumSchema } from "~/schemas/asset";
import { outboxEventTypeSchema } from "~/schemas/outbox";

import { createAssetGovernanceDao } from "./asset-governance.server";

const RESERVED_PREFIX = "db_test";
const ACTOR_CLERK_ID = `${RESERVED_PREFIX}_governance_actor_${randomUUID()}`;
const NOW = new Date("2026-08-26T20:00:00.000Z");
const CHECKSUM = sha256ChecksumSchema.parse("e".repeat(64));
const EVENT_TYPE = outboxEventTypeSchema.parse(
  `db_test.projection_absence_${randomUUID().replaceAll("-", "_")}`,
);

const db = getDatabase();
const governance = createAssetGovernanceDao(db, {
  eventTypeOverride: EVENT_TYPE,
});

let actorUserId = "";

async function seedApproved(label: string): Promise<Asset> {
  const rows: Asset[] = await db
    .insert(assets)
    .values({
      createdByUserId: actorUserId,
      purpose: "library_reference",
      originalFilename: `${RESERVED_PREFIX}-${label}.png`,
      contentType: "image/png",
      processingStatus: "ready",
      checksumSha256: CHECKSUM,
      referenceStatus: "approved",
      retentionClass: "permanent",
      approvedAt: new Date(NOW.getTime() - 60_000),
      approvedByUserId: actorUserId,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error(`expected approved asset ${label}`);
  return row;
}

async function assetRow(id: string): Promise<Asset> {
  const rows: Asset[] = await db.select().from(assets).where(eq(assets.id, id));
  const row = rows[0];
  if (row === undefined) throw new Error(`expected asset ${id}`);
  return row;
}

async function governanceAudit(assetId: string): Promise<
  Array<{
    readonly action: string;
    readonly actorUserId: string | null;
    readonly metadata: unknown;
  }>
> {
  return db
    .select({
      action: auditEvents.action,
      actorUserId: auditEvents.actorUserId,
      metadata: auditEvents.metadata,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetId, assetId),
        or(
          eq(auditEvents.action, "library.reference.removed"),
          eq(auditEvents.action, "library.reference.superseded"),
        ),
      ),
    );
}

beforeAll(async () => {
  const rows = await db
    .insert(users)
    .values({
      clerkUserId: ACTOR_CLERK_ID,
      email: `${ACTOR_CLERK_ID}@example.test`,
      displayName: "Library Governor",
    })
    .returning({ id: users.id });
  const row = rows[0];
  if (row === undefined) throw new Error("expected governance actor");
  actorUserId = row.id;
});

afterAll(async () => {
  await db.delete(auditEvents).where(eq(auditEvents.actorUserId, actorUserId));
  await db.delete(outboxEvents).where(eq(outboxEvents.eventType, EVENT_TYPE));
  await db.delete(assets).where(eq(assets.createdByUserId, actorUserId));
  await db.delete(users).where(eq(users.id, actorUserId));
});

describe("approved reference governance", () => {
  it("removes a reference while preserving approval and enqueueing absence", async () => {
    const source = await seedApproved("remove");

    expect(
      await governance.change({
        action: "remove-reference",
        assetId: source.id,
        actorUserId,
        changedAt: NOW,
        reason: "The claim guidance expired.",
      }),
    ).toEqual({ status: "removed" });

    expect(await assetRow(source.id)).toMatchObject({
      referenceStatus: "approved",
      retentionClass: "permanent",
      approvedAt: source.approvedAt,
      approvedByUserId: source.approvedByUserId,
      deletedAt: NOW,
    });
    expect(await governanceAudit(source.id)).toEqual([
      {
        action: "library.reference.removed",
        actorUserId,
        metadata: { reason: "The claim guidance expired." },
      },
    ]);
    expect(
      await db
        .select({ status: outboxEvents.status, payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, EVENT_TYPE),
            eq(outboxEvents.payload, { assetId: source.id }),
          ),
        ),
    ).toEqual([{ status: "pending", payload: { assetId: source.id } }]);
  });

  it("supersedes with a current reference and preserves replacement lineage", async () => {
    const source = await seedApproved("superseded-source");
    const replacement = await seedApproved("superseded-replacement");

    expect(
      await governance.change({
        action: "supersede-reference",
        assetId: source.id,
        replacementAssetId: replacement.id,
        actorUserId,
        changedAt: NOW,
        reason: "The new packaging is authoritative.",
      }),
    ).toEqual({ status: "superseded" });

    expect(await assetRow(source.id)).toMatchObject({
      referenceStatus: "superseded",
      retentionClass: "permanent",
      approvedAt: source.approvedAt,
      approvedByUserId: source.approvedByUserId,
      supersededByAssetId: replacement.id,
      deletedAt: null,
    });
    expect(await assetRow(replacement.id)).toMatchObject({
      referenceStatus: "approved",
      deletedAt: null,
    });
    expect(await governanceAudit(source.id)).toEqual([
      {
        action: "library.reference.superseded",
        actorUserId,
        metadata: {
          reason: "The new packaging is authoritative.",
          replacementAssetId: replacement.id,
          referenceStatus: { from: "approved", to: "superseded" },
        },
      },
    ]);
  });

  it("refuses stale and self-referential commands without another event", async () => {
    const source = await seedApproved("stale-source");
    const replacement = await seedApproved("stale-replacement");
    const input = {
      action: "supersede-reference" as const,
      assetId: source.id,
      replacementAssetId: replacement.id,
      actorUserId,
      changedAt: NOW,
      reason: "A current replacement exists.",
    };

    expect(await governance.change(input)).toEqual({ status: "superseded" });
    expect(await governance.change(input)).toEqual({ status: "not-approved" });
    expect(
      await governance.change({
        ...input,
        assetId: replacement.id,
        replacementAssetId: replacement.id,
      }),
    ).toEqual({ status: "same-reference" });
    expect(await governanceAudit(source.id)).toHaveLength(1);
  });

  it("allows only one concurrent terminal transition for a source", async () => {
    const source = await seedApproved("concurrent-source");
    const replacement = await seedApproved("concurrent-replacement");
    const results = await Promise.all([
      governance.change({
        action: "remove-reference",
        assetId: source.id,
        actorUserId,
        changedAt: NOW,
        reason: "Remove stale guidance.",
      }),
      governance.change({
        action: "supersede-reference",
        assetId: source.id,
        replacementAssetId: replacement.id,
        actorUserId,
        changedAt: NOW,
        reason: "Use current guidance.",
      }),
    ]);

    expect(
      results.filter((result) => result.status === "not-approved"),
    ).toHaveLength(1);
    expect(
      results.filter(
        (result) =>
          result.status === "removed" || result.status === "superseded",
      ),
    ).toHaveLength(1);
    expect(await governanceAudit(source.id)).toHaveLength(1);
    expect(
      await db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, EVENT_TYPE),
            eq(outboxEvents.payload, { assetId: source.id }),
          ),
        ),
    ).toHaveLength(1);
  });

  it("serializes opposite supersession directions without a replacement cycle", async () => {
    const first = await seedApproved("opposite-first");
    const second = await seedApproved("opposite-second");
    const results = await Promise.all([
      governance.change({
        action: "supersede-reference",
        assetId: first.id,
        replacementAssetId: second.id,
        actorUserId,
        changedAt: NOW,
        reason: "Second is current.",
      }),
      governance.change({
        action: "supersede-reference",
        assetId: second.id,
        replacementAssetId: first.id,
        actorUserId,
        changedAt: NOW,
        reason: "First is current.",
      }),
    ]);

    expect(
      results.filter((result) => result.status === "superseded"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "replacement-not-approved"),
    ).toHaveLength(1);

    const rows: Asset[] = await db
      .select()
      .from(assets)
      .where(inArray(assets.id, [first.id, second.id]));
    const superseded = rows.filter(
      (asset) => asset.referenceStatus === "superseded",
    );
    const current = rows.filter(
      (asset) => asset.referenceStatus === "approved",
    );
    expect(superseded).toHaveLength(1);
    expect(current).toHaveLength(1);
    expect(superseded[0]?.supersededByAssetId).toBe(current[0]?.id);
    expect(
      (await governanceAudit(first.id)).length +
        (await governanceAudit(second.id)).length,
    ).toBe(1);
    expect(
      await db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, EVENT_TYPE),
            or(
              eq(outboxEvents.payload, { assetId: first.id }),
              eq(outboxEvents.payload, { assetId: second.id }),
            ),
          ),
        ),
    ).toHaveLength(1);
  });

  it("rolls the business and audit writes back when intent enqueue fails", async () => {
    const source = await seedApproved("rollback");
    const overlongEventType = outboxEventTypeSchema.parse(
      `db_test.${"a".repeat(500)}`,
    );
    const cannotEnqueue = createAssetGovernanceDao(db, {
      eventTypeOverride: overlongEventType,
    });

    await expect(
      cannotEnqueue.change({
        action: "remove-reference",
        assetId: source.id,
        actorUserId,
        changedAt: NOW,
        reason: "This transaction must roll back.",
      }),
    ).rejects.toThrow();

    expect(await assetRow(source.id)).toMatchObject({
      referenceStatus: "approved",
      deletedAt: null,
    });
    expect(await governanceAudit(source.id)).toHaveLength(0);
  });
});
