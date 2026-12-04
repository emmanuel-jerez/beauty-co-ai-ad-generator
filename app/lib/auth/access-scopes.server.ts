import { getAuth } from "@clerk/react-router/server";
import {
  createContext,
  redirect,
  type RouterContextProvider,
} from "react-router";

import type { Database } from "~/lib/db/client.server";
import { getDatabase } from "~/lib/db/client.server";

import type { ClerkSessionIdentity } from "~/schemas/clerk-identity";
import type { AppAccessScope } from "~/schemas/access";

import { getClerkEnv } from "./clerk-env.server";
import { fetchClerkIdentityProfile } from "./clerk-profile.server";
import { readStoredUser, reconcileStoredUser } from "./identity-sync.server";
import {
  decideAccess,
  identitySyncReason,
  SIGN_IN_PATH,
} from "./access-scopes";

import type { AccessAuthContext, StoredUser } from "./auth.types";

/**
 * The auth wall, and the only way past it.
 *
 * `requireAccess()` is what the protected layout's middleware calls, and it
 * either returns an authorization context or throws. Nothing about it can be
 * satisfied by the browser: the scopes come from a Clerk session this server
 * verified, and a request that supplies its own scopes gets exactly as far as
 * one that supplies nothing.
 *
 * Note where the database sits in that sentence — beside it, not inside it.
 * Clerk decides access; Neon holds a mirror of who the person is so later
 * tables have an actor to point at. A stale or missing row changes what this
 * function *writes*, never what it *permits*.
 *
 * Everything the decision needs to be *tested* lives in the pure module beside
 * this one (`access-scopes.ts`). What is left here is wiring — Clerk, the
 * database, and the throws — which is why this file has no branches of its own
 * beyond the ones the decision hands it.
 */

/** What `getAuth()` accepts: the argument object of a middleware or loader. */
type ClerkAuthArgs = Parameters<typeof getAuth>[0];

/**
 * Carries the authorization context from the protected layout's middleware to
 * every loader and action beneath it, so they neither re-derive it nor take
 * scopes from the request. Default `null` means "the wall has not run", which
 * `requireAccessAuth()` treats as a failure rather than as permission.
 */
export const accessAuthContext = createContext<AccessAuthContext | null>(null);

export async function requireAccess(
  args: ClerkAuthArgs,
): Promise<AccessAuthContext> {
  // Reading the Clerk environment first turns a key pair that is present and
  // wrong — swapped values, an unreadable publishable key — into one loud error
  // instead of a session that silently never verifies, which would send every
  // visitor to the sign-in page and look like a Clerk outage. A key that is
  // simply absent never reaches here: `clerkMiddleware()` refuses the request.
  getClerkEnv();

  const auth = await getAuth(args);
  const decision = decideAccess({
    isAuthenticated: auth.isAuthenticated,
    userId: auth.userId,
    sessionId: auth.sessionId,
    sessionClaims: auth.sessionClaims,
  });

  if (decision.kind === "sign-in-required") {
    // The redirect carries the cache policy itself. It is issued from
    // middleware, so no route's `headers` export runs for it, and "where this
    // visitor gets sent" is per-visitor by definition. A 302 is not cacheable by
    // default, which makes this belt-and-braces rather than a fix — the cost of
    // being wrong about a CDN's defaults is a signed-out visitor being handed a
    // cached redirect meant for someone else.
    throw redirect(SIGN_IN_PATH, {
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  if (decision.kind === "denied") {
    throw forbidden(decision.reason);
  }

  const db = getDatabase();
  const stored = await readStoredUser(db, decision.identity);
  const reason = identitySyncReason({ stored, now: new Date() });

  if (reason === undefined && stored !== undefined) {
    return contextFrom(stored, decision.scopes, decision.clerkSessionId);
  }

  if (reason === "stale" && stored !== undefined) {
    // Authorization has already succeeded, and it succeeded without this row.
    // The only thing the refresh adds is a fresher email address, so a Clerk
    // API outage must not turn into a failed page — that would trade a cosmetic
    // staleness for a workspace nobody can open, once per person per day.
    return refreshOrServeStored(
      args,
      db,
      decision.identity,
      decision.scopes,
      decision.clerkSessionId,
      stored,
    );
  }

  // Nothing stored. The row cannot be served from what we have, and later
  // tables need an actor to point at, so a failure here is the honest answer.
  return syncIdentity(
    args,
    db,
    decision.identity,
    decision.scopes,
    decision.clerkSessionId,
  );
}

async function syncIdentity(
  args: ClerkAuthArgs,
  db: Database,
  identity: ClerkSessionIdentity,
  scopes: readonly AppAccessScope[],
  clerkSessionId: string,
): Promise<AccessAuthContext> {
  const profile = await fetchClerkIdentityProfile(args, identity);
  const stored = await reconcileStoredUser(db, { identity, profile });
  return contextFrom(stored, scopes, clerkSessionId);
}

async function refreshOrServeStored(
  args: ClerkAuthArgs,
  db: Database,
  identity: ClerkSessionIdentity,
  scopes: readonly AppAccessScope[],
  clerkSessionId: string,
  stored: StoredUser,
): Promise<AccessAuthContext> {
  try {
    return await syncIdentity(args, db, identity, scopes, clerkSessionId);
  } catch (error: unknown) {
    // Logged rather than swallowed: a refresh that keeps failing means Neon's
    // copy of someone's profile is drifting, and nothing else would say so.
    // Routing this to Sentry waits on the open question of how server-side
    // reporting initializes on Vercel (see the plan's lead).
    console.warn(
      "[auth] refreshing a person's profile from Clerk failed; serving the stored row",
      error,
    );
    return contextFrom(stored, scopes, clerkSessionId);
  }
}

/**
 * Join the two halves the wall keeps apart: Neon's identity for this person,
 * and the scopes the Clerk session granted this request.
 */
function contextFrom(
  stored: StoredUser,
  scopes: readonly AppAccessScope[],
  clerkSessionId: string,
): AccessAuthContext {
  return {
    userId: stored.userId,
    email: stored.email,
    displayName: stored.displayName,
    clerkUserId: stored.clerkUserId,
    clerkSessionId,
    scopes,
  };
}

/**
 * Read the authorization context a protected loader or action is running under.
 * Throws when the middleware has not run, so a route accidentally registered
 * outside the protected layout fails instead of serving data to nobody in
 * particular.
 */
export function requireAccessAuth(
  context: Readonly<RouterContextProvider>,
): AccessAuthContext {
  const auth: AccessAuthContext | null = context.get(accessAuthContext);
  if (auth === null) {
    throw new Error(
      "No access authorization context. This route must be mounted under app/routes/protected.tsx, whose middleware establishes it.",
    );
  }
  return auth;
}

/**
 * A denial the person can act on: a 403 whose body is the sentence explaining
 * what is missing, which the root error boundary renders.
 *
 * The `Cache-Control` here reaches a data request but not a document one. React
 * Router turns a thrown Response into an error-response object carrying status,
 * status text, and body, then computes the rendered page's headers from the
 * matches up to the error boundary — root, which exports no `headers`. So the
 * denial *page* ships with no cache directive rather than with this one. That is
 * acceptable: it holds no protected content, and a response asking for nothing
 * is not shared-cached by default. It is stated here because the header looks
 * load-bearing and is not; the redirect above is the case where it is.
 */
function forbidden(reason: string): Response {
  return new Response(reason, {
    status: 403,
    headers: { "Cache-Control": "private, no-store" },
  });
}
