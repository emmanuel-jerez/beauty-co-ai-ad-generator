import * as Redacted from "effect/Redacted";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClerkAuthSnapshot } from "~/lib/auth/auth.types";
import { clerkContinuationIdentitySchema } from "~/schemas/clerk-identity";

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  createClerkClient: vi.fn(),
  getClerkEnv: vi.fn(),
  getSession: vi.fn(),
  getToken: vi.fn(),
  toAuth: vi.fn(),
}));

vi.mock("@clerk/react-router/server", () => ({
  createClerkClient: mocks.createClerkClient,
}));

vi.mock("~/lib/auth/clerk-env.server", () => ({
  getClerkEnv: mocks.getClerkEnv,
}));

import {
  authorizeBackgroundContinuation,
  BackgroundAuthorizationDeniedError,
  BackgroundAuthorizationUnavailableError,
  createClerkBackgroundAuthorizationGateway,
  type BackgroundAuthorizationGateway,
} from "./background-authorization.server";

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

function gateway(
  overrides: Partial<BackgroundAuthorizationGateway> = {},
): BackgroundAuthorizationGateway {
  return {
    readSession: vi
      .fn()
      .mockResolvedValue({ status: "active", userId: "user_123" }),
    readVerifiedSession: vi.fn().mockResolvedValue(verifiedSession()),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getClerkEnv.mockReturnValue({
    CLERK_PUBLISHABLE_KEY: "pk_test_x",
    CLERK_SECRET_KEY: Redacted.make("sk_test_x"),
  });
  mocks.createClerkClient.mockReturnValue({
    sessions: {
      getSession: mocks.getSession,
      getToken: mocks.getToken,
    },
    authenticateRequest: mocks.authenticateRequest,
  });
  mocks.getSession.mockResolvedValue({
    status: "active",
    userId: "user_123",
  });
  mocks.getToken.mockResolvedValue({ jwt: "test-session-token" });
  mocks.toAuth.mockReturnValue(verifiedSession());
  mocks.authenticateRequest.mockResolvedValue({ toAuth: mocks.toAuth });
});

describe("authorizeBackgroundContinuation", () => {
  it("checks the live session before authorizing its verified token claims", async () => {
    const clerk = gateway();

    await authorizeBackgroundContinuation(
      { subject, requiredScope: "creator" },
      clerk,
    );

    expect(clerk.readSession).toHaveBeenCalledWith("sess_123");
    expect(clerk.readVerifiedSession).toHaveBeenCalledWith("sess_123");
  });

  it("does not mint a token after the original session becomes inactive", async () => {
    const readVerifiedSession = vi.fn();
    const clerk = gateway({
      readSession: vi
        .fn()
        .mockResolvedValue({ status: "revoked", userId: "user_123" }),
      readVerifiedSession,
    });

    const result = authorizeBackgroundContinuation(
      { subject, requiredScope: "creator" },
      clerk,
    );
    await expect(result).rejects.toMatchObject({
      reason: "session-not-active",
    });
    expect(readVerifiedSession).not.toHaveBeenCalled();
  });

  it("does not mint a token when the live session belongs to another person", async () => {
    const readVerifiedSession = vi.fn();
    const clerk = gateway({
      readSession: vi
        .fn()
        .mockResolvedValue({ status: "active", userId: "user_other" }),
      readVerifiedSession,
    });

    const result = authorizeBackgroundContinuation(
      { subject, requiredScope: "creator" },
      clerk,
    );
    await expect(result).rejects.toMatchObject({
      reason: "session-identity-mismatch",
    });
    expect(readVerifiedSession).not.toHaveBeenCalled();
  });

  it("denies verified claims that lack the required scope", async () => {
    const result = authorizeBackgroundContinuation(
      { subject, requiredScope: "creator" },
      gateway({
        readVerifiedSession: vi.fn().mockResolvedValue(
          verifiedSession({
            sessionClaims: { accessScopes: ["reviewer"] },
          }),
        ),
      }),
    );

    await expect(result).rejects.toBeInstanceOf(
      BackgroundAuthorizationDeniedError,
    );
    await expect(result).rejects.toMatchObject({
      reason: "required-scope-missing",
    });
  });

  it.each(["readSession", "readVerifiedSession"] as const)(
    "turns %s failures into a sanitized retryable authorization failure",
    async (method) => {
      const clerk = gateway({
        [method]: vi
          .fn()
          .mockRejectedValue(new Error("secret Clerk response body")),
      });
      const result = authorizeBackgroundContinuation(
        { subject, requiredScope: "creator" },
        clerk,
      );

      await expect(result).rejects.toBeInstanceOf(
        BackgroundAuthorizationUnavailableError,
      );
      await expect(result).rejects.not.toThrow(/secret Clerk response body/u);
    },
  );
});

describe("createClerkBackgroundAuthorizationGateway", () => {
  it("reads the current live session identity before minting", async () => {
    const clerk = createClerkBackgroundAuthorizationGateway();

    await expect(clerk.readSession("sess_123")).resolves.toEqual({
      status: "active",
      userId: "user_123",
    });
    expect(mocks.getSession).toHaveBeenCalledWith("sess_123");
    expect(mocks.getToken).not.toHaveBeenCalled();
  });

  it("mints the default token and verifies it as a session token", async () => {
    const clerk = createClerkBackgroundAuthorizationGateway();

    await expect(clerk.readVerifiedSession("sess_123")).resolves.toEqual(
      verifiedSession(),
    );
    expect(mocks.getToken).toHaveBeenCalledWith("sess_123");
    expect(mocks.authenticateRequest).toHaveBeenCalledWith(
      expect.any(Request),
      { acceptsToken: "session_token" },
    );
    expect(mocks.toAuth).toHaveBeenCalledOnce();
  });

  it("fails closed when token authentication produces no auth object", async () => {
    mocks.toAuth.mockReturnValueOnce(null);
    const clerk = createClerkBackgroundAuthorizationGateway();

    await expect(clerk.readVerifiedSession("sess_123")).resolves.toEqual({
      isAuthenticated: false,
      userId: null,
      sessionId: null,
      sessionClaims: undefined,
    });
  });
});
