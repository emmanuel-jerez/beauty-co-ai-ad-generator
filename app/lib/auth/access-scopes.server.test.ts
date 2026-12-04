import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext, StoredUser } from "./auth.types";

/**
 * The wall itself: what happens to a request, in order, for each kind of
 * session. The decision logic is tested pure in `access-scopes.test.ts`; what
 * this file covers is the wiring around it, which is where a fail-closed design
 * usually springs a leak — a `throw` that became a `return`, a read that happens
 * before the check, a write that runs for someone who was about to be denied.
 *
 * Clerk and the database are mocked because none of that is what is under test.
 * A real session and a real Neon branch are exercised by
 * `identity-sync.db.test.ts` and by signing in.
 */
interface ClerkAuthStub {
  isAuthenticated: boolean;
  userId: string | null;
  sessionId: string | null;
  sessionClaims: unknown;
}

const signedOutStub: ClerkAuthStub = {
  isAuthenticated: false,
  userId: null,
  sessionId: null,
  sessionClaims: undefined,
};

const clerkAuth: { value: ClerkAuthStub } = { value: signedOutStub };

const mocks = vi.hoisted(() => ({
  getAuth: vi.fn(),
  getDatabase: vi.fn(),
  getClerkEnv: vi.fn(),
  readStoredUser: vi.fn(),
  reconcileStoredUser: vi.fn(),
  fetchClerkIdentityProfile: vi.fn(),
}));

vi.mock("@clerk/react-router/server", () => ({
  getAuth: mocks.getAuth,
}));

vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));

vi.mock("./clerk-env.server", () => ({
  getClerkEnv: mocks.getClerkEnv,
}));

vi.mock("./identity-sync.server", () => ({
  readStoredUser: mocks.readStoredUser,
  reconcileStoredUser: mocks.reconcileStoredUser,
}));

vi.mock("./clerk-profile.server", () => ({
  fetchClerkIdentityProfile: mocks.fetchClerkIdentityProfile,
}));

const { accessAuthContext, requireAccess, requireAccessAuth } =
  await import("./access-scopes.server");
const { SIGN_IN_PATH } = await import("./access-scopes");

const stored: StoredUser = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  clerkUserId: "user_123",
  userUpdatedAt: new Date(),
};

const profile = {
  email: "ada@example.com",
  displayName: "Ada Lovelace",
};

const context: AccessAuthContext = {
  userId: stored.userId,
  email: stored.email,
  displayName: stored.displayName,
  clerkUserId: stored.clerkUserId,
  clerkSessionId: "sess_123",
  scopes: ["admin"],
};

/**
 * Stands in for the argument object a middleware receives. Clerk is mocked, so
 * nothing here reads it — it exists to be passed through, which is itself worth
 * asserting: the wall must hand the same request context to Clerk's client that
 * the middleware was called with.
 */
function middlewareArgs(): Parameters<typeof requireAccess>[0] {
  return {
    request: new Request("https://example.com/"),
    params: {},
    url: new URL("https://example.com/"),
    pattern: "/",
    context: new RouterContextProvider(),
  };
}

function signedInWith(scopes: unknown): void {
  clerkAuth.value = {
    isAuthenticated: true,
    userId: "user_123",
    sessionId: "sess_123",
    sessionClaims: scopes === undefined ? {} : { accessScopes: scopes },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clerkAuth.value = signedOutStub;
  mocks.getAuth.mockImplementation(() => Promise.resolve(clerkAuth.value));
  mocks.getDatabase.mockReturnValue({ database: true });
  mocks.getClerkEnv.mockReturnValue({
    CLERK_PUBLISHABLE_KEY: "pk_test_x",
    CLERK_SECRET_KEY: "sk_test_x",
  });
  mocks.readStoredUser.mockResolvedValue(stored);
  mocks.fetchClerkIdentityProfile.mockResolvedValue(profile);
  mocks.reconcileStoredUser.mockResolvedValue(stored);
});

async function callWall(): Promise<unknown> {
  try {
    return await requireAccess(middlewareArgs());
  } catch (thrown: unknown) {
    return thrown;
  }
}

describe("requireAccess", () => {
  it("redirects an unauthenticated request to sign in and reads nothing", async () => {
    const result = await callWall();

    expect(result).toBeInstanceOf(Response);
    if (result instanceof Response) {
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(SIGN_IN_PATH);
      // No route `headers` export runs for a middleware redirect, so it states
      // its own cache policy.
      expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    }
    // The database is not touched for a request that was never going to be
    // served: the check comes before the read, not alongside it.
    expect(mocks.readStoredUser).not.toHaveBeenCalled();
  });

  it("serves the stored person with the session's scopes on the common path", async () => {
    signedInWith(["admin"]);

    const result = await callWall();

    expect(result).toEqual(context);
    // No Clerk API call and no write on the common path.
    expect(mocks.fetchClerkIdentityProfile).not.toHaveBeenCalled();
    expect(mocks.reconcileStoredUser).not.toHaveBeenCalled();
  });

  it("takes the scopes from Clerk, never from the stored row", async () => {
    // The row holds no scope at all, so this is the assertion that authorization
    // cannot be affected by what the database happens to contain.
    signedInWith(["reviewer", "creator"]);

    const result = await callWall();

    expect(result).toMatchObject({ scopes: ["reviewer", "creator"] });
  });

  it("writes the person to Neon on a first sign-in", async () => {
    signedInWith(["creator"]);
    mocks.readStoredUser.mockResolvedValue(undefined);

    const result = await callWall();

    expect(mocks.fetchClerkIdentityProfile).toHaveBeenCalledTimes(1);
    expect(mocks.reconcileStoredUser).toHaveBeenCalledWith(
      { database: true },
      { identity: { clerkUserId: "user_123" }, profile },
    );
    expect(result).toMatchObject({ scopes: ["creator"] });
  });

  it("denies an account with no granted scope without writing anything", async () => {
    signedInWith(undefined);

    const result = await callWall();

    expect(result).toBeInstanceOf(Response);
    if (result instanceof Response) {
      expect(result.status).toBe(403);
      expect(result.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(result.text()).resolves.toContain("has not been granted");
    }
    expect(mocks.readStoredUser).not.toHaveBeenCalled();
    expect(mocks.reconcileStoredUser).not.toHaveBeenCalled();
  });

  it("denies a grant of scopes it does not recognize", async () => {
    signedInWith(["superuser"]);

    const result = await callWall();

    expect(result).toBeInstanceOf(Response);
    if (result instanceof Response) expect(result.status).toBe(403);
    expect(mocks.reconcileStoredUser).not.toHaveBeenCalled();
  });

  it("refreshes a stale row from Clerk and serves the refreshed values", async () => {
    signedInWith(["admin"]);
    mocks.readStoredUser.mockResolvedValue({
      ...stored,
      email: "old@example.com",
      userUpdatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });

    const result = await callWall();

    // Both halves matter: the refresh has to actually happen, and its result has
    // to be what the request works from. Returning the stale row after a
    // successful write would leave the daily refresh permanently invisible — no
    // failure, no log, and an address that never updates.
    expect(mocks.fetchClerkIdentityProfile).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ email: "ada@example.com" });
  });

  it("serves the stored row when a horizon refresh cannot reach Clerk", async () => {
    signedInWith(["admin"]);
    mocks.readStoredUser.mockResolvedValue({
      ...stored,
      email: "old@example.com",
      userUpdatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });
    mocks.fetchClerkIdentityProfile.mockRejectedValue(
      new Error("clerk backend unavailable"),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await callWall();

    // Authorization already succeeded, and it succeeded without this row.
    // Failing the page to keep an email address fresh would trade a cosmetic
    // staleness for an unusable workspace.
    expect(result).toMatchObject({
      email: "old@example.com",
      scopes: ["admin"],
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails when a first sign-in cannot reach Clerk", async () => {
    signedInWith(["creator"]);
    mocks.readStoredUser.mockResolvedValue(undefined);
    mocks.fetchClerkIdentityProfile.mockRejectedValue(
      new Error("clerk backend unavailable"),
    );

    const result = await callWall();

    // There is no row for later tables to point at, and nothing to serve in its
    // place, so failing is the honest answer.
    expect(result).toBeInstanceOf(Error);
  });

  it("fails loudly when Clerk's keys are missing", async () => {
    signedInWith(["admin"]);
    mocks.getClerkEnv.mockImplementation(() => {
      throw new Error("Invalid Clerk environment — CLERK_SECRET_KEY: required");
    });

    const result = await callWall();

    // The alternative is worse than an error page: without a secret key every
    // session fails verification, so every visitor would be redirected to a
    // sign-in page that cannot work either.
    expect(result).toBeInstanceOf(Error);
    expect(mocks.getAuth).not.toHaveBeenCalled();
  });
});

describe("requireAccessAuth", () => {
  it("returns the context the wall established", () => {
    const provider = new RouterContextProvider();
    provider.set(accessAuthContext, context);

    expect(requireAccessAuth(provider)).toEqual(context);
  });

  it("throws when a route runs outside the protected layout", () => {
    // The failure mode this catches: a route registered outside the protected
    // block in app/routes.ts, whose loader would otherwise read a null context.
    expect(() => requireAccessAuth(new RouterContextProvider())).toThrowError(
      /must be mounted under app\/routes\/protected\.tsx/u,
    );
  });
});
