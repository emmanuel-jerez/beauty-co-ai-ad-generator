import { eq } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import { users } from "~/lib/db/schema";
import type {
  ClerkIdentityProfile,
  ClerkSessionIdentity,
} from "~/schemas/clerk-identity";

import type { StoredUser } from "./auth.types";

/**
 * Neon's half of Clerk synchronization: read what this workspace records about
 * a person, and write what Clerk says when the two disagree.
 *
 * The division of labour matters, and it is narrower than it looks. Clerk
 * decides who exists and what they may do; these rows record only *who*, so
 * that later tables — audit actor, authorship, approvals — have a stable
 * foreign key that survives a Clerk identifier changing. Nothing in this module
 * grants or withholds access, and no failure here can: the wall has already
 * decided by the time it is called.
 *
 * Everything is server-only. The database client may never be imported from a
 * browser bundle, which `local/server-only-db-imports` enforces.
 */

/**
 * Read the person behind a Clerk session, or `undefined` when this workspace
 * has never seen them.
 */
export async function readStoredUser(
  db: Database,
  identity: ClerkSessionIdentity,
): Promise<StoredUser | undefined> {
  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      userUpdatedAt: users.updatedAt,
    })
    .from(users)
    .where(eq(users.clerkUserId, identity.clerkUserId))
    .limit(1);

  const row = rows[0];
  if (row === undefined) return undefined;

  return {
    userId: row.userId,
    email: row.email,
    displayName: row.displayName,
    clerkUserId: identity.clerkUserId,
    userUpdatedAt: row.userUpdatedAt,
  };
}

/**
 * Bring Neon's record of a person in line with Clerk.
 *
 * One upsert, so no transaction: the previous model wrote an organization, a
 * person and a membership that had to land together or not at all, and that
 * requirement disappeared with the two tables. Invariant 12's transaction-capable
 * driver is still what approval-state transitions and the outbox will need — it
 * is simply not needed here any more.
 *
 * Every value written has already been through `clerkIdentityProfileSchema`,
 * which normalizes the email to the lowercase, trimmed form `users_email_check`
 * accepts and turns a blank display name into NULL. Both constraints would
 * reject the alternative loudly, and that is the point: a red write beats bad
 * data.
 */
export async function reconcileStoredUser(
  db: Database,
  input: {
    readonly identity: ClerkSessionIdentity;
    readonly profile: ClerkIdentityProfile;
  },
): Promise<StoredUser> {
  const { identity, profile } = input;

  const rows = await db
    .insert(users)
    .values({
      clerkUserId: identity.clerkUserId,
      email: profile.email,
      displayName: profile.displayName,
    })
    .onConflictDoUpdate({
      target: users.clerkUserId,
      set: { email: profile.email, displayName: profile.displayName },
    })
    .returning({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      updatedAt: users.updatedAt,
    });

  const row = rows[0];
  if (row === undefined) {
    // A `RETURNING` clause on an upsert always yields the affected row, so an
    // empty result means the driver returned something this code does not
    // understand. Failing here keeps that from becoming a confusing undefined
    // further along.
    throw new Error(
      "Clerk synchronization wrote no user row; the upsert returned nothing.",
    );
  }

  return {
    userId: row.id,
    email: row.email,
    displayName: row.displayName,
    clerkUserId: identity.clerkUserId,
    userUpdatedAt: row.updatedAt,
  };
}
