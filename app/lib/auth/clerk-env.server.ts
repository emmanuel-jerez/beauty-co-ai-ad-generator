import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";
import type * as Redacted from "effect/Redacted";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import {
  noSurroundingWhitespace,
  requiredSecret,
  requiredString,
} from "~/lib/env/config-variable.server";

import { clerkFrontendApiHostFromPublishableKey } from "./clerk-frontend-api";

/**
 * Clerk's two keys, validated where they are consumed.
 *
 * `app/lib/env/env.server.ts` owns the variables the server bundle needs
 * generally and explains why integration-owned variables are checked at their
 * consumer instead. Clerk's belong here for a concrete reason: they are
 * required for anyone to reach protected content, but the database test suite
 * and the `db:*` scripts have no business needing them, and adding them to the
 * general config would make every query in those contexts demand a Clerk
 * instance.
 *
 * Why validate at all, when `@clerk/react-router` reads `process.env` itself?
 * Because of what it does *not* check. A missing secret key is the SDK's own
 * business: `clerkMiddleware()` refuses the request outright, so no route runs.
 * What it accepts without complaint is a key pair that is present and wrong — the
 * two values swapped between variables, a publishable key that decodes to
 * nothing, a trailing newline from a copy-paste that then lands inside a script
 * tag. Each of those presents as sessions that will not verify or a
 * Content-Security-Policy naming no Clerk origin, both of which read as a Clerk
 * outage. Reading the keys through this module turns them into one error naming
 * the variable and where its value lives.
 *
 * Neither key is read from `.env`, deliberately. Both come from Bitwarden
 * Secrets Manager locally and from Vercel environment variables when deployed
 * (docs/secrets.md). The publishable key is not a secret — it ships to every
 * browser, which is why it is the one value here that is not `Redacted` — but it
 * identifies one Clerk instance, and keeping the pair together is what stops a
 * development key from reaching production or the reverse.
 *
 * The only explicit unwrap site is
 * `app/lib/workflows/background-authorization.server.ts`. A durable
 * continuation has no request object for Clerk's React Router helper, so that
 * server-only gateway hands the validated key to Clerk's Backend API client
 * and never returns, logs, stores, or serializes the value.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

export interface ClerkEnv {
  /** Not a secret: `rootAuthLoader()` ships it to every browser. */
  readonly CLERK_PUBLISHABLE_KEY: string;
  readonly CLERK_SECRET_KEY: Redacted.Redacted<string>;
}

/**
 * The prefix checks catch the mistake that actually happens: the two values
 * swapped between variables. Everything after the prefix is opaque, and no
 * error message ever includes it — a secret key echoed into a log to prove it
 * was malformed is a secret in a log.
 */
export const clerkConfig: Config.Config<ClerkEnv> = Config.all({
  CLERK_PUBLISHABLE_KEY: requiredString({
    name: "CLERK_PUBLISHABLE_KEY",
    requirements: [
      {
        requirement: "must be a Clerk publishable key (pk_test_… or pk_live_…)",
        accepts: (value: string) => /^pk_(?:test|live)_/u.test(value),
      },
      // Passed through `rootAuthLoader()` to the browser, so a stray newline
      // from a copied secret would land inside a script tag rather than fail
      // loudly.
      noSurroundingWhitespace(),
    ],
  }),
  CLERK_SECRET_KEY: requiredSecret({
    name: "CLERK_SECRET_KEY",
    requirements: [
      {
        requirement: "must be a Clerk secret key (sk_test_… or sk_live_…)",
        accepts: (value: string) => /^sk_(?:test|live)_/u.test(value),
      },
      noSurroundingWhitespace(),
    ],
  }),
});

/**
 * Read Clerk's environment from a supplied provider. The seam a test uses to
 * prove this parser's behaviour without touching `process.env`.
 */
export function readClerkEnv(
  provider: ConfigProvider.ConfigProvider,
): ClerkEnv {
  return readConfig(clerkConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid Clerk environment — ${issues}. Both keys come from Bitwarden locally and Vercel environment variables when deployed, never from a repository file (docs/secrets.md).`,
  });
}

/**
 * Validate an env-like record against the Clerk config. Pure (no `process.env`
 * access) so it can be unit-tested with crafted inputs, and so the error
 * message can be asserted to carry no key material.
 */
export function parseClerkEnv(env: NodeJS.ProcessEnv): ClerkEnv {
  return readClerkEnv(envConfigProvider(env));
}

let cachedClerkEnv: ClerkEnv | undefined;

/**
 * Lazily-validated singleton view of Clerk's environment. Validation runs the
 * first time a consumer asks, not at module load, so importing this file — from
 * a test, or from a module that only sometimes authenticates — cannot fail a
 * process that was never going to need Clerk.
 */
export function getClerkEnv(): ClerkEnv {
  if (cachedClerkEnv === undefined) {
    cachedClerkEnv = readClerkEnv(processConfigProvider());
  }
  return cachedClerkEnv;
}

/**
 * The Clerk instance host the Content-Security-Policy has to name, or
 * `undefined` when this process has no readable Clerk configuration.
 *
 * Deliberately does not throw: a header policy is the wrong place to fail a
 * misconfiguration. The auth wall (`access-scopes.server.ts`) reads the
 * same environment through `getClerkEnv()` and does throw, so nothing reaches
 * protected content on a broken configuration.
 *
 * Which case this actually covers is worth knowing. With both keys *absent*,
 * `clerkMiddleware()` refuses the request before any of this runs, so every
 * route fails — including `robots.txt`, which needs no Clerk instance at all.
 * What is left to this function is a key that is present but unreadable: the
 * policy then names no Clerk origin, and the wall produces the error that
 * explains why.
 */
export function getClerkFrontendApiHost(): string | undefined {
  try {
    return clerkFrontendApiHostFromPublishableKey(
      getClerkEnv().CLERK_PUBLISHABLE_KEY,
    );
  } catch {
    return undefined;
  }
}
