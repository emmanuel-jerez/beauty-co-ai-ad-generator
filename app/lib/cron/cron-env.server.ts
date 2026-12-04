import type * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";
import type * as Redacted from "effect/Redacted";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import {
  noSurroundingWhitespace,
  optionalSecret,
} from "~/lib/env/config-variable.server";

/**
 * The shared secret that authorizes a scheduled route.
 *
 * Validated here rather than read at the point of use, for the same reason as
 * Clerk's keys (`app/lib/auth/clerk-env.server.ts`): an integration-owned
 * variable belongs to its integration, not to the general server config, and a
 * variable checked in one explicit place produces one explicit error.
 *
 * `CRON_SECRET` is a Vercel environment variable and a Bitwarden secret; it is
 * never written into a repository file (docs/secrets.md). Vercel attaches
 * `Authorization: Bearer $CRON_SECRET` to its own scheduled requests when the
 * variable is set on the project, which is what makes it the whole
 * authorization story for a cron route.
 *
 * Absent and invalid are treated differently on purpose. Absent means "no cron
 * has been configured yet", and the route denies every request — including
 * Vercel's — which is the fail-closed answer while the pipeline that sets it is
 * still being built. Present but too short is a configuration mistake, and
 * mistakes are loud.
 *
 * The value leaves this module redacted. `cron-auth.server.ts` is the only
 * place that unwraps it, inside the constant-time comparison that is the
 * route's whole door.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

/**
 * Short enough to type, long enough that guessing is not a strategy. Vercel's
 * own generator produces far more than this; the floor exists to catch a
 * placeholder someone pasted in to make a deploy go green.
 */
export const CRON_SECRET_MIN_LENGTH = 16;

export const cronSecretConfig: Config.Config<
  Redacted.Redacted<string> | undefined
> = optionalSecret({
  name: "CRON_SECRET",
  // Preserve the operational distinction: absent or empty means the cron is
  // intentionally unconfigured and therefore denied; malformed is an error.
  emptyValue: "absent",
  requirements: [
    {
      requirement: `must be at least ${CRON_SECRET_MIN_LENGTH} characters`,
      accepts: (value: string) => value.length >= CRON_SECRET_MIN_LENGTH,
    },
    noSurroundingWhitespace(),
  ],
});

/**
 * Read the cron secret from a supplied provider. The seam a test uses to prove
 * this parser's behaviour without touching `process.env`.
 */
export function readCronSecret(
  provider: ConfigProvider.ConfigProvider,
): Redacted.Redacted<string> | undefined {
  return readConfig(cronSecretConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid cron environment — ${issues}. The value lives in Bitwarden locally and in a Vercel environment variable when deployed, never in a repository file (docs/secrets.md).`,
  });
}

/**
 * Validate a cron secret from an env-like record. Pure (no `process.env`
 * access) so it can be unit-tested with crafted inputs, and so the error
 * message can be asserted to carry no secret material.
 */
export function parseCronSecret(
  env: NodeJS.ProcessEnv,
): Redacted.Redacted<string> | undefined {
  return readCronSecret(envConfigProvider(env));
}

let cachedCronSecret: Redacted.Redacted<string> | undefined;
let cronSecretRead = false;

/**
 * Lazily-validated view of `CRON_SECRET`, or `undefined` when none is
 * configured. Validation runs on first ask rather than at module load, so
 * importing a route that schedules work cannot fail a process that was never
 * going to run it.
 */
export function getCronSecret(): Redacted.Redacted<string> | undefined {
  if (!cronSecretRead) {
    cachedCronSecret = readCronSecret(processConfigProvider());
    cronSecretRead = true;
  }
  return cachedCronSecret;
}
