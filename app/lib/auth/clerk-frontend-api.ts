/**
 * Derives the Clerk Frontend API host from a publishable key.
 *
 * The browser loads Clerk's JavaScript and talks to Clerk's Frontend API on a
 * host that differs per instance: `<slug>.clerk.accounts.dev` for a development
 * instance, `clerk.<your-domain>` for production. The Content-Security-Policy
 * in `app/lib/routing/security-headers.server.ts` has to name that host, and a
 * hard-coded wildcard would either be too broad or — worse — silently wrong the
 * first time this app runs against a production Clerk instance, where the
 * symptom is a sign-in page that renders nothing.
 *
 * A publishable key encodes exactly that host: `pk_test_` or `pk_live_`
 * followed by base64 of `<host>$`. Verified 2026-08-17 by decoding a real
 * development key. Clerk does not export a parser for this from
 * `@clerk/react-router` or `@clerk/backend`, so the ~10 lines live here with a
 * test rather than reaching into a transitive `@clerk/shared` import.
 *
 * This is a *derivation*, never a validation: a key this cannot read yields
 * `undefined`, and the caller decides what that means. Nothing here talks to
 * the network.
 */

/** `pk_test_` / `pk_live_`, then the base64 payload. */
const PUBLISHABLE_KEY_PATTERN = /^pk_(?:test|live)_([A-Za-z0-9+/=_-]+)$/u;

/**
 * Hostname characters only. Guards against a decoded payload that is not a
 * host at all (a corrupted key, or a value from some other system) ending up
 * inside a CSP directive, where a stray space or semicolon would change the
 * meaning of the whole header rather than just that entry.
 */
const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/iu;

export function clerkFrontendApiHostFromPublishableKey(
  publishableKey: string,
): string | undefined {
  const encoded: string | undefined =
    PUBLISHABLE_KEY_PATTERN.exec(publishableKey)?.[1];
  if (encoded === undefined) return undefined;

  let decoded: string;
  try {
    decoded = atob(encoded);
  } catch {
    // Not base64. Nothing to derive, and nothing to report: the caller's
    // env validation already refuses a key that fails its prefix check, so
    // reaching here means a well-prefixed key with a broken payload.
    return undefined;
  }

  // Clerk terminates the payload with `$`; older keys are otherwise identical.
  const host: string = decoded.endsWith("$") ? decoded.slice(0, -1) : decoded;
  return HOSTNAME_PATTERN.test(host) ? host : undefined;
}
