import { describe, expect, it } from "vitest";

import { APP_ACCESS_SCOPES } from "~/schemas/access";

import {
  ACCESS_SCOPES_CLAIM,
  appAccessScopesFromClaims,
  decideAccess,
  hasAccessScope,
  hasAnyAccessScope,
  identitySyncReason,
  IDENTITY_REFRESH_INTERVAL_MS,
} from "./access-scopes";
import type { ClerkAuthSnapshot, StoredUser } from "./auth.types";

/**
 * The whole access policy is in this module, and it is pure, so every branch is
 * reachable without a Clerk session or a database. That is the reason the
 * split exists: the server module beside it is wiring, and wiring is the part
 * that is expensive to test and cheap to read.
 */

function snapshot(
  overrides: Partial<ClerkAuthSnapshot> = {},
): ClerkAuthSnapshot {
  return {
    isAuthenticated: true,
    userId: "user_123",
    sessionId: "sess_123",
    sessionClaims: { [ACCESS_SCOPES_CLAIM]: ["creator"] },
    ...overrides,
  };
}

function storedUser(overrides: Partial<StoredUser> = {}): StoredUser {
  return {
    userId: "22222222-2222-4222-8222-222222222222",
    email: "ada@example.com",
    displayName: "Ada Lovelace",
    clerkUserId: "user_123",
    userUpdatedAt: new Date("2026-08-18T00:00:00.000Z"),
    ...overrides,
  };
}

describe("decideAccess", () => {
  it("sends a signed-out request to sign in", () => {
    expect(decideAccess(snapshot({ isAuthenticated: false }))).toEqual({
      kind: "sign-in-required",
    });
  });

  it("grants the scopes the session carries", () => {
    const decision = decideAccess(snapshot());

    expect(decision).toEqual({
      kind: "granted",
      identity: { clerkUserId: "user_123" },
      clerkSessionId: "sess_123",
      scopes: ["creator"],
    });
  });

  it("carries every granted scope, not just the first", () => {
    const decision = decideAccess(
      snapshot({ sessionClaims: { accessScopes: ["admin", "creator"] } }),
    );

    expect(decision).toMatchObject({ scopes: ["admin", "creator"] });
  });

  it("denies an account nobody has granted a scope", () => {
    const decision = decideAccess(snapshot({ sessionClaims: {} }));

    expect(decision).toMatchObject({ kind: "denied" });
    // The denial names what would fix it, so the person reads it as "ask an
    // administrator" rather than "my account is broken".
    if (decision.kind !== "denied") throw new Error("expected a denial");
    for (const scope of APP_ACCESS_SCOPES) {
      expect(decision.reason).toContain(scope);
    }
  });

  it("denies a grant made entirely of scopes it does not recognize", () => {
    // A scope this version does not know must not be treated as access. The
    // cost of the other direction is someone inheriting abilities nobody
    // described.
    expect(
      decideAccess(
        snapshot({ sessionClaims: { accessScopes: ["superuser"] } }),
      ),
    ).toMatchObject({ kind: "denied" });
  });

  it("denies an authenticated session carrying no user identifier", () => {
    expect(decideAccess(snapshot({ userId: null }))).toMatchObject({
      kind: "denied",
    });
  });

  it("denies an authenticated session carrying no session identifier", () => {
    expect(decideAccess(snapshot({ sessionId: null }))).toMatchObject({
      kind: "denied",
    });
  });

  it("never consults the environment", () => {
    // Invariant 13: there is no development bypass, in any form. Proving it
    // behaviorally here complements the source scan in no-auth-bypass.test.ts.
    const original = process.env["NODE_ENV"];
    try {
      process.env["NODE_ENV"] = "development";
      expect(decideAccess(snapshot({ isAuthenticated: false }))).toEqual({
        kind: "sign-in-required",
      });
      expect(decideAccess(snapshot({ sessionClaims: {} }))).toMatchObject({
        kind: "denied",
      });
    } finally {
      if (original === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = original;
    }
  });
});

describe("appAccessScopesFromClaims", () => {
  it("reads the configured custom claim", () => {
    expect(
      appAccessScopesFromClaims({ [ACCESS_SCOPES_CLAIM]: ["admin"] }),
    ).toEqual(["admin"]);
  });

  it("reads the same value from wholesale public metadata", () => {
    // An instance configured to ship `metadata` instead of a named claim has to
    // reach the same answer, because which one arrives is a Dashboard choice
    // this repository does not control.
    expect(
      appAccessScopesFromClaims({ metadata: { accessScopes: ["reviewer"] } }),
    ).toEqual(["reviewer"]);
  });

  it("merges both locations without repeating a scope", () => {
    expect(
      appAccessScopesFromClaims({
        accessScopes: ["admin"],
        metadata: { accessScopes: ["admin", "creator"] },
      }),
    ).toEqual(["admin", "creator"]);
  });

  it("accepts a single scope written without brackets", () => {
    // The value is whatever an administrator typed into public metadata.
    expect(appAccessScopesFromClaims({ accessScopes: "admin" })).toEqual([
      "admin",
    ]);
  });

  it("keeps the recognized scopes beside an unrecognized one", () => {
    // Dropping the unknown entry rather than the whole grant: a newer version's
    // scope must not cost someone their existing access.
    expect(
      appAccessScopesFromClaims({ accessScopes: ["admin", "superuser"] }),
    ).toEqual(["admin"]);
  });

  it.each([
    ["no claims at all", undefined],
    ["null", null],
    ["a string instead of an object", "admin"],
    ["an array instead of an object", ["admin"]],
    ["a claim of the wrong type", { accessScopes: 7 }],
    ["a nested claim of the wrong type", { metadata: "creator" }],
  ])("yields no scopes for %s", (_label, claims) => {
    // Every one of these is a Dashboard misconfiguration, and every one has to
    // read as "no access" rather than as an exception on a page load.
    expect(appAccessScopesFromClaims(claims)).toEqual([]);
  });
});

describe("scope helpers", () => {
  it("answers for a single scope", () => {
    expect(hasAccessScope(["admin", "creator"], "creator")).toBe(true);
    expect(hasAccessScope(["creator"], "admin")).toBe(false);
  });

  it("answers for any of several", () => {
    expect(hasAnyAccessScope(["creator"], ["admin", "creator"])).toBe(true);
    expect(hasAnyAccessScope(["creator"], ["admin", "reviewer"])).toBe(false);
  });

  it("grants nothing on an empty list", () => {
    expect(hasAnyAccessScope([], APP_ACCESS_SCOPES)).toBe(false);
  });
});

describe("identitySyncReason", () => {
  const now = new Date("2026-08-18T12:00:00.000Z");

  it("calls an unseen person absent", () => {
    expect(identitySyncReason({ stored: undefined, now })).toBe("absent");
  });

  it("leaves a fresh row alone", () => {
    expect(
      identitySyncReason({ stored: storedUser({ userUpdatedAt: now }), now }),
    ).toBeUndefined();
  });

  it("calls a row past the horizon stale", () => {
    const stored = storedUser({
      userUpdatedAt: new Date(now.getTime() - IDENTITY_REFRESH_INTERVAL_MS),
    });

    expect(identitySyncReason({ stored, now })).toBe("stale");
  });

  it("treats a row stamped in the future as fresh", () => {
    // Clock skew between Postgres and this process reads as a negative age.
    // Treating it as infinitely stale would mean a write on every request.
    const stored = storedUser({
      userUpdatedAt: new Date(now.getTime() + 60_000),
    });

    expect(identitySyncReason({ stored, now })).toBeUndefined();
  });

  it("has no reason that depends on a role", () => {
    // The old model had a third reason — a stored role disagreeing with Clerk.
    // Neon stores no role now, so nothing here can disagree about access.
    const stored = storedUser({ userUpdatedAt: now });
    expect(identitySyncReason({ stored, now })).toBeUndefined();
  });
});
