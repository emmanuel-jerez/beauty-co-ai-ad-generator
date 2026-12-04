import { randomUUID } from "node:crypto";

import { eq, like } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import { users } from "~/lib/db/schema";
import { expectConstraintViolation } from "../../../tests/db/constraint-violations";
import type { ClerkSessionIdentity } from "~/schemas/clerk-identity";

import { readStoredUser, reconcileStoredUser } from "./identity-sync.server";

/**
 * What this suite is for: proving that Clerk synchronization writes what the
 * schema demands, against a real Postgres.
 *
 * Three claims cannot be made without a database. That the constraints
 * `app/schemas/clerk-identity.ts` mirrors are the ones Postgres actually
 * enforces. That a second sign-in updates rather than duplicates — the
 * uniqueness that makes one person one row. And that the upsert really
 * refreshes `updated_at`, which is the column the refresh horizon reads.
 *
 * Note what this suite no longer claims, because the module no longer does it:
 * there is no multi-table transaction to roll back. One person is one row, and
 * a rejected write leaves nothing partial by construction rather than by a
 * transaction boundary. The transaction *capability* invariant 12 requires is
 * still proven, in `app/lib/db/schema.db.test.ts`.
 *
 * Every identifier this file writes starts with the reserved `db_test` prefix.
 * Real rows carry Clerk identifiers (`user_…`), so the namespaces cannot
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

function identity(
  overrides: Partial<ClerkSessionIdentity> = {},
): ClerkSessionIdentity {
  return { clerkUserId: reservedId("user"), ...overrides };
}

function profile(
  overrides: Partial<{ email: string; displayName: string | null }> = {},
): { email: string; displayName: string | null } {
  return {
    email: `${RESERVED_PREFIX}.${randomUUID()}@example.com`,
    displayName: "Ada Lovelace",
    ...overrides,
  };
}

// Suites clean up after themselves; the sweep is only the backstop for a run
// that was killed.
afterAll(async () => {
  await db.delete(users).where(like(users.clerkUserId, RESERVED_PATTERN));
});

describe("Clerk identity synchronization", () => {
  it("creates the person on a first sign-in", async () => {
    const session = identity();
    const clerkProfile = profile();

    const written = await reconcileStoredUser(db, {
      identity: session,
      profile: clerkProfile,
    });

    expect(written.email).toBe(clerkProfile.email);
    expect(written.clerkUserId).toBe(session.clerkUserId);

    // Read it back through the request path's own query rather than trusting
    // the return value: the wall reads this, so this is the assertion that
    // matters.
    const stored = await readStoredUser(db, session);
    expect(stored).toMatchObject({
      userId: written.userId,
      email: clerkProfile.email,
      displayName: "Ada Lovelace",
    });
  });

  it("stores no role or scope alongside the person", async () => {
    // The property that makes a stale row harmless: there is nothing in it that
    // could disagree with Clerk about access.
    const session = identity();
    await reconcileStoredUser(db, { identity: session, profile: profile() });

    const stored = await readStoredUser(db, session);
    expect(stored).not.toHaveProperty("role");
    expect(stored).not.toHaveProperty("scopes");
  });

  it("reports nobody for a session this workspace has never seen", async () => {
    expect(await readStoredUser(db, identity())).toBeUndefined();
  });

  it("updates instead of duplicating when the same person signs in again", async () => {
    const session = identity();
    await reconcileStoredUser(db, {
      identity: session,
      profile: profile({ displayName: "Ada L" }),
    });

    // Second pass: Clerk now reports a corrected name and a new address.
    const renamedEmail = `${RESERVED_PREFIX}.renamed.${randomUUID()}@example.com`;
    const updated = await reconcileStoredUser(db, {
      identity: session,
      profile: profile({ email: renamedEmail, displayName: "Ada Lovelace" }),
    });

    const rows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.clerkUserId, session.clerkUserId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(updated.userId);

    expect(await readStoredUser(db, session)).toMatchObject({
      email: renamedEmail,
      displayName: "Ada Lovelace",
    });
  });

  it("clears a display name Clerk no longer has", async () => {
    const session = identity();
    await reconcileStoredUser(db, {
      identity: session,
      profile: profile({ displayName: "Ada Lovelace" }),
    });

    await reconcileStoredUser(db, {
      identity: session,
      profile: profile({ displayName: null }),
    });

    // NULL rather than an empty string — `users_display_name_check` refuses the
    // latter, so a schema that drifted here would fail loudly.
    expect((await readStoredUser(db, session))?.displayName).toBeNull();
  });

  it("refreshes the row's timestamp, which is what the refresh horizon reads", async () => {
    const session = identity();
    const first = await reconcileStoredUser(db, {
      identity: session,
      profile: profile(),
    });
    const before = await readStoredUser(db, session);

    await reconcileStoredUser(db, {
      identity: session,
      profile: profile({ displayName: "Ada Second" }),
    });
    const after = await readStoredUser(db, session);

    expect(before?.userId).toBe(first.userId);
    // Strictly greater, not "at least": each upsert reads the Postgres clock
    // afresh. An equal timestamp would mean the write stopped refreshing
    // `updated_at` — and the horizon would then fire on every request past a
    // day old, silently turning one Clerk API call and one write into a
    // per-request cost.
    expect(after?.userUpdatedAt.getTime()).toBeGreaterThan(
      before?.userUpdatedAt.getTime() ?? 0,
    );
  });

  it("fails on the email index when a re-invited person arrives with a new Clerk ID", async () => {
    // Pins a known, deferred failure rather than asserting a good outcome.
    // `onConflictDoUpdate` targets `clerk_user_id`, so a Clerk account that was
    // deleted and re-invited — new identifier, same address — misses the
    // conflict target and collides on `uq_users_email` instead. The upsert
    // cannot resolve it, and the wall's first-sign-in branch has no fallback,
    // so that person cannot sign in until the stale row is removed by hand.
    //
    // Failing is correct: silently rebinding the row would let a deleted
    // account's history follow a new one. The surface is what is wrong, and the
    // plan carries it as a follow-up under MR-05. This test exists so that
    // whichever way it is resolved is a deliberate change to this assertion
    // rather than a behavior that drifted.
    const email = `${RESERVED_PREFIX}.reinvited.${randomUUID()}@example.com`;
    await reconcileStoredUser(db, {
      identity: identity(),
      profile: profile({ email }),
    });

    await expectConstraintViolation(
      () =>
        reconcileStoredUser(db, {
          identity: identity(),
          profile: profile({ email }),
        }),
      "uq_users_email",
    );
  });

  it("writes nothing when the profile is one Postgres refuses", async () => {
    const session = identity();

    // An email address that has not been through
    // `app/schemas/clerk-identity.ts` — the exact value `users_email_check`
    // exists to refuse. The schema and the constraint are meant to accept the
    // same set, and this is the half that proves the constraint is real.
    await expectConstraintViolation(
      () =>
        reconcileStoredUser(db, {
          identity: session,
          profile: profile({ email: "NotNormalized@Example.COM" }),
        }),
      "users_email_check",
    );

    expect(await readStoredUser(db, session)).toBeUndefined();
  });
});
