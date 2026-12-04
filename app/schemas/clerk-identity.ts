import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe what this application accepts *from Clerk*:
// the identity carried by a verified session, and the profile fields read back
// from Clerk's Backend API before they are written to Neon.
//
// Clerk is the authority on who exists, so nothing here re-litigates identity.
// What these schemas do enforce is the shape Postgres already requires, so a
// bad value fails at the edge of the request with a message naming the field
// rather than deep inside a transaction with a message naming a constraint.
// Both halves must stay true at once: every schema below is paired with a
// CHECK constraint in `app/lib/db/schema.ts`, and `app/lib/auth/identity-sync.db.test.ts`
// drives the pairing against a real database.

/**
 * A Clerk identifier (`user_…`). Opaque to this application: it belongs to
 * another system, so only emptiness is ours to judge. Matches
 * `users_clerk_user_id_check`.
 */
const clerkIdentifierSchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty Clerk identifier" });

/**
 * The mirror of `users_email_check`'s shape test: one or more characters, `@`,
 * at least one character, a dot, and at least two characters after it. The
 * database is deliberately not the place to litigate RFC 5322 and neither is
 * this, so the two stay loose *and identical* — a value this accepts is a value
 * Postgres accepts.
 */
const DATABASE_EMAIL_SHAPE = /^.+@.+\..{2,}/u;

/**
 * An email address normalized to the only form `users.email` stores.
 *
 * `users_email_check` requires `email = lower(btrim(email))`, and
 * `uq_users_email` means the normalization is what makes one address one
 * person: without it `Ada@example.com` and `ada@example.com` are two rows for
 * one human. Normalizing here rather than at each call site is what lets every
 * writer — first sign-in, a primary-email change, a seed script — inherit the
 * same rule.
 */
export const normalizedEmailSchema = z
  .string()
  .transform((value: string) => value.trim().toLowerCase())
  .pipe(z.email({ error: "must be an email address" }))
  .refine((value: string) => DATABASE_EMAIL_SHAPE.test(value), {
    error: "must be an email address users_email_check accepts",
  });

/**
 * A display name, normalized to `string | null`.
 *
 * `users_display_name_check` accepts NULL or a non-blank string, so a Clerk
 * user with no name set (or a name of spaces) becomes NULL rather than an
 * empty string that the CHECK would reject.
 */
export const optionalDisplayNameSchema = z
  .string()
  .nullish()
  .transform((value: string | null | undefined) => {
    const trimmed: string = (value ?? "").trim();
    return trimmed === "" ? null : trimmed;
  });

/**
 * Who the current request is, according to a Clerk session this server has
 * already verified.
 *
 * One field, because one field is all identity takes: the Clerk user ID. What
 * the person may *do* is a separate concern carried by the `accessScopes`
 * custom claim and parsed by `app/schemas/access.ts` — kept apart on purpose,
 * so a grant that is missing or malformed reads as "no scopes" without also
 * making the request anonymous.
 */
export const clerkSessionIdentitySchema = z.object({
  clerkUserId: clerkIdentifierSchema,
});

export type ClerkSessionIdentity = z.infer<typeof clerkSessionIdentitySchema>;

/**
 * The non-secret Clerk identifiers a durable continuation stores so it can
 * reauthorize the same live session and person. A session token and a snapshot
 * of scopes are deliberately absent.
 */
export const clerkContinuationIdentitySchema = z.object({
  clerkUserId: clerkIdentifierSchema,
  clerkSessionId: clerkIdentifierSchema,
});

export type ClerkContinuationIdentity = z.infer<
  typeof clerkContinuationIdentitySchema
>;

/**
 * The profile fields Clerk's Backend API supplies for a synchronization write.
 * A session token carries no email address, so these come from an API read —
 * see `app/lib/auth/clerk-profile.server.ts` for when that read happens.
 */
export const clerkIdentityProfileSchema = z.object({
  email: normalizedEmailSchema,
  displayName: optionalDisplayNameSchema,
});

export type ClerkIdentityProfile = z.infer<typeof clerkIdentityProfileSchema>;
