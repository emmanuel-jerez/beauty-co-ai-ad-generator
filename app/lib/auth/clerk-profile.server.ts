import { clerkClient } from "@clerk/react-router/server";

import {
  clerkIdentityProfileSchema,
  type ClerkIdentityProfile,
  type ClerkSessionIdentity,
} from "~/schemas/clerk-identity";

/**
 * Reads the fields Clerk keeps but does not put in a session token.
 *
 * A verified session tells this server who the user is and what they may do,
 * and nothing else. `users.email` and `users.display_name` therefore come from
 * an API read. Clerk can be configured to add those as claims instead, and this
 * deliberately does not depend on that: a repository that needs a Dashboard
 * setting to be right in order to store a correct email address has moved a
 * data contract somewhere nobody reviews.
 *
 * The `accessScopes` claim is the deliberate exception to that rule, and the
 * asymmetry is worth naming. Scopes have to come from the token because they
 * are read on every request and an API call per request is not affordable; the
 * price is that one Dashboard setting is load-bearing, which is why
 * `access-scopes.ts` documents the exact claim template and fails closed
 * without it.
 *
 * The cost is one API call, paid only when Neon actually has to be written —
 * first sign-in, or once a day per person (`IDENTITY_REFRESH_INTERVAL_MS` in
 * `access-scopes.ts`). Ordinary requests behind the auth wall never reach this
 * module.
 *
 * The middleware arguments are passed through rather than a client being built
 * from environment variables here, because `clerkClient()` resolves the same
 * options `clerkMiddleware()` used for this request.
 */

/** What `clerkClient()` accepts: the argument object of a middleware or loader. */
type ClerkClientArgs = Parameters<typeof clerkClient>[0];

export async function fetchClerkIdentityProfile(
  args: ClerkClientArgs,
  identity: ClerkSessionIdentity,
): Promise<ClerkIdentityProfile> {
  const client = clerkClient(args);
  const user = await client.users.getUser(identity.clerkUserId);

  const primaryEmail = user.emailAddresses.find(
    (candidate) => candidate.id === user.primaryEmailAddressId,
  );
  // Falling back to the first address rather than failing: Clerk marks a
  // primary only once an address is verified, and an invited user's first
  // request can arrive in the window before that. One address is still one
  // person's address.
  const emailAddress: string | undefined =
    primaryEmail?.emailAddress ?? user.emailAddresses[0]?.emailAddress;

  const profile = clerkIdentityProfileSchema.safeParse({
    email: emailAddress,
    displayName: user.fullName,
  });
  if (!profile.success) {
    // Names the field and the reason, never the value: this runs on a signed-in
    // person's data, and an email address in a server log is a small privacy
    // leak that costs nothing to avoid.
    const issues: string = profile.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `Clerk returned a profile this workspace cannot store — ${issues}.`,
    );
  }

  return profile.data;
}
