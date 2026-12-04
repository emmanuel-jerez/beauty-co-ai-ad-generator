import type { ClerkAuthSnapshot } from "~/lib/auth/auth.types";
import { decideAccess, hasAccessScope } from "~/lib/auth/access-scopes";
import type { AppAccessScope } from "~/schemas/access";
import type { ClerkContinuationIdentity } from "~/schemas/clerk-identity";

export type BackgroundAuthorizationDenialReason =
  "session-not-active" | "session-identity-mismatch" | "required-scope-missing";

export type BackgroundAuthorizationDecision =
  | { readonly kind: "authorized" }
  | {
      readonly kind: "denied";
      readonly reason: BackgroundAuthorizationDenialReason;
    };

/**
 * Apply the foreground access policy to a freshly minted and verified token
 * for the continuation's original Clerk session.
 *
 * The caller separately proves that session is still active before minting.
 * This function then requires the token to identify the exact persisted
 * session and person and reads scopes only through `decideAccess`, the same
 * verified-claim boundary used by request middleware.
 */
export function decideBackgroundAuthorization(input: {
  readonly subject: ClerkContinuationIdentity;
  readonly requiredScope: AppAccessScope;
  readonly verifiedSession: ClerkAuthSnapshot;
}): BackgroundAuthorizationDecision {
  if (!input.verifiedSession.isAuthenticated) {
    return { kind: "denied", reason: "session-not-active" };
  }
  if (
    input.verifiedSession.userId !== input.subject.clerkUserId ||
    input.verifiedSession.sessionId !== input.subject.clerkSessionId
  ) {
    return { kind: "denied", reason: "session-identity-mismatch" };
  }

  const foregroundDecision = decideAccess(input.verifiedSession);
  if (
    foregroundDecision.kind !== "granted" ||
    !hasAccessScope(foregroundDecision.scopes, input.requiredScope)
  ) {
    return { kind: "denied", reason: "required-scope-missing" };
  }

  return { kind: "authorized" };
}
