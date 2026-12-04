import { randomUUID } from "node:crypto";

import { eq, like, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import { auditEvents, users } from "~/lib/db/schema";
import { expectConstraintViolation } from "../../../tests/db/constraint-violations";

import { recordAuditEvent } from "./audit.server";

/**
 * What this suite is for: proving that `audit_events` really is append-only,
 * really refuses to lose its actor, and really commits with the write it
 * describes — three claims that are constraints in Postgres and prose
 * everywhere else.
 *
 * Every identifier this file writes starts with the reserved `db_test` prefix:
 * Clerk identifiers on `users`, and the action namespace on `audit_events`.
 * Real rows carry Clerk identifiers (`user_…`) and product action namespaces,
 * so the two cannot overlap, and `scripts/db-test-sweep.ts` clears the reserved
 * one before each run in case a previous run was killed mid-test.
 */
const RESERVED_PREFIX = "db_test";

/** Matches the reserved prefix; `\_` keeps `_` literal for LIKE. */
const RESERVED_PATTERN = "db\\_test%";

const db = getDatabase();

function reservedId(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

function reservedAction(label: string): string {
  return `${RESERVED_PREFIX}.${label}`;
}

async function insertUser(label: string): Promise<string> {
  const clerkUserId = reservedId(label);
  const rows = await db
    .insert(users)
    .values({ clerkUserId, email: `${clerkUserId}@example.test` })
    .returning({ id: users.id });

  const row = rows[0];
  if (row === undefined) {
    throw new Error("expected the database to return the inserted user");
  }
  return row.id;
}

// Audit rows first: the foreign key restricts, so deleting a person before
// their history is exactly the operation this table refuses.
afterAll(async () => {
  await db
    .delete(auditEvents)
    .where(like(auditEvents.action, RESERVED_PATTERN));
  await db.delete(users).where(like(users.clerkUserId, RESERVED_PATTERN));
});

describe("recording an audit event", () => {
  it("stores who did what to which thing", async () => {
    const actorId = await insertUser("actor");

    const recorded = await recordAuditEvent(db, {
      actor: { kind: "user", userId: actorId },
      action: reservedAction("asset_promoted"),
      targetType: "asset",
      targetId: "asset-1",
      metadata: { from: "draft", to: "approved" },
    });

    expect(recorded.actorUserId).toBe(actorId);
    expect(recorded.metadata).toEqual({ from: "draft", to: "approved" });
    expect(recorded.createdAt).toBeInstanceOf(Date);
  });

  it("stores a system event with no actor at all", async () => {
    const recorded = await recordAuditEvent(db, {
      actor: { kind: "system" },
      action: reservedAction("sweep_completed"),
      targetType: "outbox_event",
    });

    expect(recorded.actorKind).toBe("system");
    expect(recorded.actorUserId).toBeNull();
    expect(recorded.targetId).toBeNull();
  });
});

describe("audit_events constraints", () => {
  it("refuses a user action that names nobody", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "user",
          actorUserId: null,
          action: reservedAction("anonymous_user"),
          targetType: "asset",
        }),
      "audit_events_actor_check",
    );
  });

  it("refuses a system action wearing someone's name", async () => {
    const actorId = await insertUser("mislabelled");

    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "system",
          actorUserId: actorId,
          action: reservedAction("mislabelled"),
          targetType: "asset",
        }),
      "audit_events_actor_check",
    );
  });

  it("refuses an unknown actor kind", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "robot",
          action: reservedAction("unknown_kind"),
          targetType: "asset",
        }),
      "audit_events_actor_kind_check",
    );
  });

  it("refuses an action that is not a dotted namespace", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "system",
          action: "promoted",
          targetType: "asset",
        }),
      "audit_events_action_check",
    );
  });

  it("treats the action separator as a literal dot", async () => {
    // The escape survives TypeScript, Drizzle, the generated migration, and
    // Postgres — or it does not, and the format silently accepts anything.
    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "system",
          action: "db_test@separator",
          targetType: "asset",
        }),
      "audit_events_action_check",
    );
  });

  it("refuses a blank target id rather than storing an empty string", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(auditEvents).values({
          actorKind: "system",
          action: reservedAction("blank_target"),
          targetType: "asset",
          targetId: "   ",
        }),
      "audit_events_target_id_check",
    );
  });
});

describe("audit history is append-only", () => {
  it("refuses to rewrite a recorded fact", async () => {
    const recorded = await recordAuditEvent(db, {
      actor: { kind: "system" },
      action: reservedAction("immutable"),
      targetType: "asset",
      targetId: "asset-1",
    });

    // The ORM stamps updated_at from the Postgres clock on every UPDATE it
    // issues, and the CHECK requires it to equal created_at — so the rewrite
    // lands on a rejected write instead of on the row.
    await expectConstraintViolation(
      () =>
        db
          .update(auditEvents)
          .set({ targetId: "asset-2" })
          .where(eq(auditEvents.id, recorded.id)),
      "audit_events_append_only_check",
    );

    const rows = await db
      .select({ targetId: auditEvents.targetId })
      .from(auditEvents)
      .where(eq(auditEvents.id, recorded.id));
    expect(rows[0]?.targetId).toBe("asset-1");
  });
});

describe("audit history outlives its actor", () => {
  it("refuses to delete a person who has history", async () => {
    const actorId = await insertUser("undeletable");
    await recordAuditEvent(db, {
      actor: { kind: "user", userId: actorId },
      action: reservedAction("acted"),
      targetType: "asset",
      targetId: "asset-1",
    });

    // `restrict`, never `cascade`: deleting a person must not delete the record
    // of what they did.
    await expectConstraintViolation(
      () => db.delete(users).where(eq(users.id, actorId)),
      "fk_audit_events_actor_user_id",
    );
  });
});

describe("an audit record commits with what it describes", () => {
  it("leaves nothing behind when the business write rolls back", async () => {
    const action = reservedAction("rolled_back");
    const clerkUserId = reservedId("rolled-back");

    await expect(
      db.transaction(async (tx) => {
        const inserted = await tx
          .insert(users)
          .values({ clerkUserId, email: `${clerkUserId}@example.test` })
          .returning({ id: users.id });
        const actorId = inserted[0]?.id ?? "";

        await recordAuditEvent(tx, {
          actor: { kind: "user", userId: actorId },
          action,
          targetType: "user",
          targetId: actorId,
        });

        tx.rollback();
      }),
    ).rejects.toThrow();

    const audited = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditEvents)
      .where(eq(auditEvents.action, action));
    const people = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.clerkUserId, clerkUserId));

    expect(audited[0]?.count).toBe(0);
    expect(people[0]?.count).toBe(0);
  });
});
