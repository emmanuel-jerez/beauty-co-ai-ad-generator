import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "./config-source.server";
import { optionalString, requiredSecret } from "./config-variable.server";
import type { ServerEnv } from "./env.types";

/**
 * Server-only environment.
 *
 * Covers the variables the server bundle needs generally. Integration-owned
 * variables are checked where they are consumed instead: the Sentry boot
 * instrumentation (`instrument.server.mjs`) runs before this module exists
 * in the bundle, so it reads `process.env` directly, and the source-map
 * upload credentials are checked in the build configs that use them.
 * Whichever applies, check a variable somewhere explicit rather than
 * reading `process.env` at the point of use.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix
 * keeps it out of the client bundle.
 */

const DATABASE_URL_SHAPE =
  "must be a postgres:// or postgresql:// connection URL";

/**
 * The connection string, held redacted for its whole life in this process.
 *
 * It is a credential and lives in BWS locally and in a Vercel sensitive
 * environment variable when deployed (docs/secrets.md), never in `.env` or any
 * other repository file. The protocol check catches the realistic mistakes — an
 * empty string, a shell-expanded fragment, a URL for the wrong service —
 * without asserting anything about the host, so pointing a command at a
 * different Neon branch stays a deliberate act rather than something the parser
 * has an opinion about. `app/lib/db/client.server.ts` is the only place that
 * unwraps it, at the pool constructor that needs the string.
 */
const databaseUrl = requiredSecret({
  name: "DATABASE_URL",
  requirements: [
    { requirement: DATABASE_URL_SHAPE, accepts: isPostgresConnectionUrl },
  ],
});

/**
 * Optional because local dev and CI run with error reporting disabled.
 *
 * The boot instrumentation reads `process.env` directly (it runs before the
 * bundle), so this entry validates the DSN only when the server env is first
 * read through `getServerEnv()` — which happens on the first database query,
 * and nowhere else. One consequence worth knowing: a malformed DSN in a
 * deployed environment surfaces as a failed query rather than a failed boot.
 * The error names the variable, and the alternative — validating a whole env
 * schema per integration — costs more than that one confusing message. The
 * value itself lives in Vercel env vars and BWS, never in repository files.
 */
const sentryDsn = optionalString({
  name: "SENTRY_DSN",
  requirements: [{ requirement: "must be a URL", accepts: isUrl }],
  // Preserve the prior Zod contract: absence disables Sentry, while an entry
  // explicitly set to an empty string is malformed and fails loudly.
  emptyValue: "validate",
});

export const serverConfig: Config.Config<ServerEnv> = Config.all({
  DATABASE_URL: databaseUrl,
  SENTRY_DSN: sentryDsn,
});

/**
 * Read the server env from a supplied provider. The seam a test uses to prove
 * this parser's behaviour without touching `process.env`.
 *
 * `.env` hydration is not this module's job any more. It belongs to
 * `processConfigProvider()` (`config-source.server.ts`), which is the only path
 * anything in the repository takes to `process.env` — so every reader gets the
 * same loaded environment whether or not this file was imported. See
 * `dotenv.server.ts`.
 */
export function readServerEnv(
  provider: ConfigProvider.ConfigProvider,
): ServerEnv {
  return readConfig(serverConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid server environment — ${issues}. Set non-sensitive values in .env; secrets stay in BWS or Vercel env vars (docs/secrets.md).`,
  });
}

/**
 * Validate an env-like record against the server config. Pure (no process.env
 * access) so it can be unit-tested with crafted inputs.
 */
export function parseServerEnv(env: NodeJS.ProcessEnv): ServerEnv {
  return readServerEnv(envConfigProvider(env));
}

/**
 * Lazily-validated singleton view of the server env. The validation runs
 * the first time a consumer calls this, not at module load — that way
 * modules that only need `serverConfig` or `parseServerEnv` (e.g. unit tests)
 * can import this file without triggering a validation failure when the
 * test harness does not surface `.env` into `process.env`.
 */
let cachedServerEnv: ServerEnv | undefined;

export function getServerEnv(): ServerEnv {
  if (cachedServerEnv === undefined) {
    cachedServerEnv = readServerEnv(processConfigProvider());
  }
  return cachedServerEnv;
}

function isPostgresConnectionUrl(value: string): boolean {
  const url: URL | undefined = parseUrl(value);
  return url !== undefined && /^postgres(ql)?:$/u.test(url.protocol);
}

function isUrl(value: string): boolean {
  return parseUrl(value) !== undefined;
}

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}
