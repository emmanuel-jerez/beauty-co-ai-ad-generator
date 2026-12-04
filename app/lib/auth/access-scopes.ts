import {
  accessScopesClaimSchema,
  APP_ACCESS_SCOPES,
  type AppAccessScope,
} from "~/schemas/access";
import { clerkContinuationIdentitySchema } from "~/schemas/clerk-identity";

import type {
  AccessDecision,
  ClerkAuthSnapshot,
  StoredUser,
} from "./auth.types";

/**
 * Where an unauthenticated request is sent. Also what `app/root.tsx` passes to
 * Clerk as the post-sign-out destination — Clerk owns that navigation, so this
 * constant only supplies the value.
 */
export const SIGN_IN_PATH = "/sign-in";

/**
 * How long a person's Neon row is trusted before Clerk is asked again.
 *
 * Nothing about authorization depends on this. Scopes ride in the session
 * token and refresh with it, roughly once a minute, so a grant or a revocation
 * lands without any horizon here. What this covers is the field the token does
 * not carry: a person's email address or display name changing in Clerk.
 * Re-reading Clerk's Backend API on every request to catch that would add a
 * network round trip to every page for a change that happens roughly never;
 * never re-reading it would let Neon hold a stale address indefinitely. A day
 * is the compromise, and it costs one API call per person per day — a call
 * whose failure is survivable, because a horizon-triggered refresh falls back
 * to the stored row rather than failing the request.
 */
export const IDENTITY_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * The custom claim this application reads, and the shape an administrator has
 * to configure in the Clerk Dashboard for it to arrive:
 *
 * ```json
 * { "accessScopes": "{{user.public_metadata.accessScopes}}" }
 * ```
 *
 * Exported so the missing-claim denial can name it, and so a test can assert
 * the two never drift apart.
 */
export const ACCESS_SCOPES_CLAIM = "accessScopes";

/**
 * Pull the granted scopes out of a verified session's claims.
 *
 * Two locations are read, and both are deliberate. The custom claim above is
 * the configured path. `metadata.accessScopes` is where the same value lands if
 * an instance is set up to ship public metadata wholesale instead of a named
 * claim — a Dashboard choice this repository does not control and should not
 * break on. Reading both means the setup that a Clerk quickstart produces and
 * the setup documented here converge on the same answer.
 *
 * Anything unparseable yields an empty list. That is the fail-closed direction:
 * an administrator who typos a grant leaves someone locked out, which is
 * visible and fixable, rather than accidentally admitted, which is neither.
 */
export function appAccessScopesFromClaims(
  claims: unknown,
): readonly AppAccessScope[] {
  if (!isRecord(claims)) return [];

  const direct = accessScopesClaimSchema.parse(claims[ACCESS_SCOPES_CLAIM]);
  const metadata = claims["metadata"];
  const nested = isRecord(metadata)
    ? accessScopesClaimSchema.parse(metadata[ACCESS_SCOPES_CLAIM])
    : [];

  const merged: AppAccessScope[] = [...direct];
  for (const scope of nested) {
    if (!merged.includes(scope)) merged.push(scope);
  }
  return merged;
}

/**
 * Decide what a Clerk session entitles a request to, before touching the
 * database.
 *
 * Pure and fail-closed: every path that is not an authenticated session
 * carrying at least one recognized scope is a redirect or a denial.
 *
 * Requiring a scope is a deliberate strictness this workspace keeps. Clerk
 * admits only people an administrator invited, so an account with no scopes is
 * someone mid-onboarding rather than an attacker — but this is an internal tool
 * holding brand knowledge and campaign material, and "invited but not yet
 * granted anything" should read the same as "not granted anything". The cost of
 * being wrong in that direction is one person told to ask an administrator.
 *
 * There is no environment check anywhere in this function, and there must never
 * be one: the reference repository's `NODE_ENV === "development"` bypass is the
 * single pattern this repository refuses to port (invariant 13). Development
 * signs in against a real Clerk account with real scopes, or it does not sign
 * in.
 */
export function decideAccess(snapshot: ClerkAuthSnapshot): AccessDecision {
  if (!snapshot.isAuthenticated) {
    return { kind: "sign-in-required" };
  }

  const continuationIdentity = clerkContinuationIdentitySchema.safeParse({
    clerkUserId: snapshot.userId,
    clerkSessionId: snapshot.sessionId,
  });
  if (!continuationIdentity.success) {
    // Clerk reporting an authenticated session with no user ID is a shape this
    // application has never seen and cannot act on. Denying beats guessing.
    return {
      kind: "denied",
      reason:
        "This session is authenticated but carries no complete session identity, so it cannot be authorized.",
    };
  }

  const scopes = appAccessScopesFromClaims(snapshot.sessionClaims);
  if (scopes.length === 0) {
    return {
      kind: "denied",
      reason: `This account has not been granted access to this workspace yet. An administrator has to add one of ${APP_ACCESS_SCOPES.join(", ")} to it before it can be used.`,
    };
  }

  return {
    kind: "granted",
    identity: { clerkUserId: continuationIdentity.data.clerkUserId },
    clerkSessionId: continuationIdentity.data.clerkSessionId,
    scopes,
  };
}

/**
 * Whether an authorization context carries a given scope. This is the helper
 * every mutation guards on — the wall proves someone belongs here, and these
 * prove they may do the specific thing (brief §5: every authorization decision
 * is enforced server-side, regardless of what the UI hides).
 */
export function hasAccessScope(
  granted: readonly AppAccessScope[],
  scope: AppAccessScope,
): boolean {
  return granted.includes(scope);
}

export function hasAnyAccessScope(
  granted: readonly AppAccessScope[],
  scopes: readonly AppAccessScope[],
): boolean {
  return scopes.some((scope: AppAccessScope) => granted.includes(scope));
}

/**
 * Why Neon has to be written before this request can be served, or `undefined`
 * when it does not.
 *
 * The two reasons are deliberately distinguished rather than collapsed into a
 * boolean, because they do not tolerate failure equally. Nothing stored means
 * there is no row for later tables to point at, so the write has to succeed. A
 * row merely past the refresh horizon is different: the only thing at stake is
 * how fresh an email address is, so `access-scopes.server.ts` serves the stored
 * row when that refresh fails.
 *
 * The old model had a third reason — a stored role that no longer matched
 * Clerk. It is gone because Neon no longer stores a role: there is nothing left
 * here that could disagree with Clerk about access.
 */
export type IdentitySyncReason = "absent" | "stale";

export function identitySyncReason(input: {
  readonly stored: StoredUser | undefined;
  readonly now: Date;
  readonly refreshIntervalMs?: number;
}): IdentitySyncReason | undefined {
  const { stored, now } = input;
  if (stored === undefined) return "absent";

  const refreshIntervalMs: number =
    input.refreshIntervalMs ?? IDENTITY_REFRESH_INTERVAL_MS;
  const ageMs: number = now.getTime() - stored.userUpdatedAt.getTime();
  // A row stamped in the future (a clock skew between Postgres and this
  // process) reads as a negative age. Treat it as fresh rather than as
  // infinitely stale, so skew cannot turn into a write on every request.
  return ageMs >= refreshIntervalMs ? "stale" : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
