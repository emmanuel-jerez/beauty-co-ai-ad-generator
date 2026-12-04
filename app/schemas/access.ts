import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md): client, server, forms, webhooks, and structured outputs
// import from here instead of hand-rolling per-surface validation.

/**
 * The access vocabulary, and the only place it is spelled out.
 *
 * These are the three archetypes in the product brief §5 (Creator, Reviewer,
 * Administrator). The brief keeps the *permission matrix* configurable
 * (§27.4), so nothing here says what a scope may do — that decision belongs to
 * the server-side authorization helpers, not to this list.
 *
 * They are *scopes* rather than a single role because that is what Clerk
 * carries: `user.public_metadata.accessScopes` is an array, surfaced to the
 * session token by a custom claim, so one person can hold several at once. An
 * administrator who also creates is two scopes on one account rather than a
 * precedence rule someone has to remember.
 *
 * Nothing in Postgres constrains these values. That is the deliberate
 * difference from the organization-membership model this replaced: Clerk is
 * the authority on who may do what, and Neon mirrors *identity* only. There is
 * consequently no CHECK constraint to keep this array in step with, and no
 * parity test — the schema here is the whole contract.
 */
export const appAccessScopeSchema = z.enum(["admin", "reviewer", "creator"]);

export type AppAccessScope = z.infer<typeof appAccessScopeSchema>;

/** Every scope, for iteration (denial messages, tests, admin pickers). */
export const APP_ACCESS_SCOPES: readonly AppAccessScope[] =
  appAccessScopeSchema.options;

/**
 * What a session token's custom claim is allowed to look like.
 *
 * Clerk substitutes `{{user.public_metadata.accessScopes}}` verbatim, so the
 * claim is whatever an administrator typed into that person's public metadata:
 * an array in the ordinary case, a bare string if someone wrote one scope
 * without brackets, and missing entirely for an account nobody has granted
 * anything. All three are shapes this application has to survive, so the schema
 * accepts them and normalizes rather than treating the last two as errors —
 * a malformed grant must read as "no access", never as an exception on a page
 * load.
 *
 * Unrecognized entries are dropped rather than rejected. A scope this version
 * does not know is one a newer version might, and one unknown string beside a
 * valid `admin` must not cost someone their access.
 */
export const accessScopesClaimSchema = z
  .unknown()
  .transform((value: unknown): AppAccessScope[] => {
    const candidates: unknown[] = Array.isArray(value) ? value : [value];
    const scopes: AppAccessScope[] = [];
    for (const candidate of candidates) {
      const parsed = appAccessScopeSchema.safeParse(candidate);
      if (parsed.success && !scopes.includes(parsed.data)) {
        scopes.push(parsed.data);
      }
    }
    return scopes;
  });
