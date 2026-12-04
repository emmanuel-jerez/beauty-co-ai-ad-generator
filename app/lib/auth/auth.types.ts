import type { AppAccessScope } from "~/schemas/access";
import type { ClerkSessionIdentity } from "~/schemas/clerk-identity";

/**
 * The authorization context every protected loader and action works from.
 *
 * The split is the point. `scopes` comes from the Clerk session token this
 * server verified — Clerk is the authority on what someone may do, and no
 * database read can grant or withhold it. `userId` is Neon's UUID for the same
 * person, present so later tables (audit actor, authorship) have a foreign key
 * to point at. A loader must never re-derive either from the request.
 */
export interface AccessAuthContext {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly scopes: readonly AppAccessScope[];
  readonly clerkUserId: string;
  /** Non-secret handle used to reauthorize durable continuations with Clerk. */
  readonly clerkSessionId: string;
}

/**
 * A person as Neon currently records them. `userUpdatedAt` is what the refresh
 * horizon in `access-scopes.ts` reads — see the note on `updated_at` in
 * `app/lib/db/schema.ts` for what that column does and does not promise.
 *
 * Note what is absent: no scope, no role. Neon mirrors identity and nothing
 * else, so a stale row here can cost a fresh email address and can never cost
 * or grant access.
 */
export interface StoredUser {
  readonly userId: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly clerkUserId: string;
  readonly userUpdatedAt: Date;
}

/**
 * What to do with a request, decided from a Clerk session alone and before any
 * database work. Every branch is a deliberate outcome: there is no fourth,
 * implicit "allow anyway" case.
 */
export type AccessDecision =
  | { readonly kind: "sign-in-required" }
  | { readonly kind: "denied"; readonly reason: string }
  | {
      readonly kind: "granted";
      readonly identity: ClerkSessionIdentity;
      readonly clerkSessionId: string;
      readonly scopes: readonly AppAccessScope[];
    };

/**
 * The subset of Clerk's `Auth` object the access decision reads. Declared
 * structurally so the policy stays a pure function of three values and can be
 * tested without constructing a Clerk session.
 *
 * `sessionClaims` is `unknown` rather than a claim type because its shape is
 * decided in the Clerk Dashboard, not in this repository. Treating it as
 * untrusted input and parsing it (invariant 14) is what keeps a Dashboard edit
 * from becoming a runtime crash on every page.
 */
export interface ClerkAuthSnapshot {
  readonly isAuthenticated: boolean;
  readonly userId: string | null;
  readonly sessionId: string | null;
  readonly sessionClaims: unknown;
}
