import { createClerkClient } from "@clerk/react-router/server";
import * as Redacted from "effect/Redacted";

import type { ClerkAuthSnapshot } from "~/lib/auth/auth.types";
import { getClerkEnv } from "~/lib/auth/clerk-env.server";
import type { AppAccessScope } from "~/schemas/access";
import {
  clerkContinuationIdentitySchema,
  type ClerkContinuationIdentity,
} from "~/schemas/clerk-identity";

import {
  decideBackgroundAuthorization,
  type BackgroundAuthorizationDenialReason,
} from "./background-authorization";

export interface BackgroundAuthorizationGateway {
  readSession(clerkSessionId: string): Promise<{
    readonly status: string;
    readonly userId: string | null;
  }>;
  readVerifiedSession(clerkSessionId: string): Promise<ClerkAuthSnapshot>;
}

export async function authorizeBackgroundContinuation(
  input: {
    readonly subject: ClerkContinuationIdentity;
    readonly requiredScope: AppAccessScope;
  },
  gateway: BackgroundAuthorizationGateway = createClerkBackgroundAuthorizationGateway(),
): Promise<void> {
  const subject = clerkContinuationIdentitySchema.parse(input.subject);
  let session: Awaited<
    ReturnType<BackgroundAuthorizationGateway["readSession"]>
  >;
  try {
    session = await gateway.readSession(subject.clerkSessionId);
  } catch {
    throw new BackgroundAuthorizationUnavailableError();
  }

  if (session.status !== "active") {
    throw new BackgroundAuthorizationDeniedError("session-not-active");
  }
  if (session.userId !== subject.clerkUserId) {
    throw new BackgroundAuthorizationDeniedError("session-identity-mismatch");
  }

  let verifiedSession: ClerkAuthSnapshot;
  try {
    verifiedSession = await gateway.readVerifiedSession(subject.clerkSessionId);
  } catch {
    throw new BackgroundAuthorizationUnavailableError();
  }

  const decision = decideBackgroundAuthorization({
    subject,
    requiredScope: input.requiredScope,
    verifiedSession,
  });
  if (decision.kind === "denied") {
    throw new BackgroundAuthorizationDeniedError(decision.reason);
  }
}

export function createClerkBackgroundAuthorizationGateway(): BackgroundAuthorizationGateway {
  const env = getClerkEnv();
  const client = createClerkClient({
    publishableKey: env.CLERK_PUBLISHABLE_KEY,
    secretKey: Redacted.value(env.CLERK_SECRET_KEY),
    telemetry: { disabled: true },
  });

  return {
    async readSession(clerkSessionId: string) {
      const session = await client.sessions.getSession(clerkSessionId);
      return { status: session.status, userId: session.userId };
    },
    async readVerifiedSession(clerkSessionId: string) {
      // Omitting a JWT template asks Clerk for the session's default token,
      // whose custom claims are configured from public_metadata. The token is
      // short-lived, held only in this call, and verified before any claim is
      // accepted as authority.
      const token = await client.sessions.getToken(clerkSessionId);
      const requestState = await client.authenticateRequest(
        new Request("https://workflow-continuation.invalid/", {
          headers: { Authorization: `Bearer ${token.jwt}` },
        }),
        { acceptsToken: "session_token" },
      );
      const auth = requestState.toAuth();
      if (auth === null) {
        return {
          isAuthenticated: false,
          userId: null,
          sessionId: null,
          sessionClaims: undefined,
        };
      }
      return {
        isAuthenticated: auth.isAuthenticated,
        userId: auth.userId,
        sessionId: auth.sessionId,
        sessionClaims: auth.sessionClaims,
      };
    },
  };
}

export class BackgroundAuthorizationDeniedError extends Error {
  readonly reason: BackgroundAuthorizationDenialReason;

  constructor(reason: BackgroundAuthorizationDenialReason) {
    super(`Background continuation denied: ${reason}.`);
    this.name = "BackgroundAuthorizationDeniedError";
    this.reason = reason;
  }
}

export class BackgroundAuthorizationUnavailableError extends Error {
  constructor() {
    super("Background continuation authorization could not be confirmed.");
    this.name = "BackgroundAuthorizationUnavailableError";
  }
}
