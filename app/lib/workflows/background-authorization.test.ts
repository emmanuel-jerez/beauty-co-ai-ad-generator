import { describe, expect, it } from "vitest";

import { decideAccess } from "~/lib/auth/access-scopes";
import type { ClerkAuthSnapshot } from "~/lib/auth/auth.types";
import { clerkContinuationIdentitySchema } from "~/schemas/clerk-identity";

import { decideBackgroundAuthorization } from "./background-authorization";

const subject = clerkContinuationIdentitySchema.parse({
  clerkUserId: "user_123",
  clerkSessionId: "sess_123",
});

function verifiedSession(
  overrides: Partial<ClerkAuthSnapshot> = {},
): ClerkAuthSnapshot {
  return {
    isAuthenticated: true,
    userId: "user_123",
    sessionId: "sess_123",
    sessionClaims: { accessScopes: ["creator"] },
    ...overrides,
  };
}

describe("decideBackgroundAuthorization", () => {
  it("authorizes the original session from its verified token claims", () => {
    expect(
      decideBackgroundAuthorization({
        subject,
        requiredScope: "creator",
        verifiedSession: verifiedSession(),
      }),
    ).toEqual({ kind: "authorized" });
  });

  it("uses the exact foreground claim policy for direct and nested claims", () => {
    const claimSets: readonly unknown[] = [
      { accessScopes: ["creator"] },
      { metadata: { accessScopes: ["creator"] } },
      { accessScopes: ["reviewer"] },
      { accessScopes: ["unknown"] },
      {},
    ];

    for (const sessionClaims of claimSets) {
      const snapshot = verifiedSession({ sessionClaims });
      const foreground = decideAccess(snapshot);
      const background = decideBackgroundAuthorization({
        subject,
        requiredScope: "creator",
        verifiedSession: snapshot,
      });
      const foregroundHasCreator =
        foreground.kind === "granted" && foreground.scopes.includes("creator");

      expect(background.kind === "authorized").toBe(foregroundHasCreator);
    }
  });

  it("denies a token that is not an authenticated active session", () => {
    expect(
      decideBackgroundAuthorization({
        subject,
        requiredScope: "creator",
        verifiedSession: verifiedSession({ isAuthenticated: false }),
      }),
    ).toEqual({ kind: "denied", reason: "session-not-active" });
  });

  it.each([
    ["another person", { userId: "user_other" }],
    ["another session", { sessionId: "sess_other" }],
    ["no person", { userId: null }],
    ["no session", { sessionId: null }],
  ])("denies a verified token for %s", (_label, overrides) => {
    expect(
      decideBackgroundAuthorization({
        subject,
        requiredScope: "creator",
        verifiedSession: verifiedSession(overrides),
      }),
    ).toEqual({ kind: "denied", reason: "session-identity-mismatch" });
  });

  it("denies a verified token without the required scope", () => {
    expect(
      decideBackgroundAuthorization({
        subject,
        requiredScope: "creator",
        verifiedSession: verifiedSession({
          sessionClaims: { accessScopes: ["reviewer"] },
        }),
      }),
    ).toEqual({ kind: "denied", reason: "required-scope-missing" });
  });
});
