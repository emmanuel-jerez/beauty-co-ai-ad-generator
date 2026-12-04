import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import {
  noSurroundingWhitespace,
  optionalString,
} from "~/lib/env/config-variable.server";

/**
 * The refusal that keeps a deployment which is not production off production's
 * database.
 *
 * It exists because that was not a hypothetical. Until 2026-08-25 one Vercel
 * variable row carried `DATABASE_URL` for Production and Preview together, so
 * every preview deployment read and wrote production — the delivery pipeline's
 * own smoke sign-in among them. Nothing failed, because nothing was looking:
 * the symptom only surfaced when a production cron picked up an asset uploaded
 * through a preview deployment and could not find its bytes, the Blob stores
 * being separated when the database was not.
 *
 * The configuration is fixed, and a fixed configuration is exactly what this
 * guard does not trust. A variable can be re-scoped by hand, an integration can
 * re-sync one, and a `vercel deploy` from a laptop answers to nobody's
 * pipeline. So the property is asserted where it can be checked — in the
 * process about to open the connection — rather than assumed from a dashboard.
 *
 * Two independent statements have to agree for the refusal to be meaningful,
 * which is the same reasoning `production-migrate.server.ts` records for the
 * migration gate: `DATABASE_URL` says where this deployment is going, and
 * `PRODUCTION_DATABASE_HOST` says where production is. One value cannot check
 * itself.
 *
 * The comparison normalizes Neon's pooled hostname before making it, because
 * one database answers to two names and the variable can only hold one. Neon
 * builds the pooled hostname by appending `-pooler` to the endpoint id — its
 * own documentation distinguishes the two strings by exactly that suffix, and
 * says the pooled endpoint is always available — so production is reachable
 * under both spellings whichever one an operator recorded. Comparing the raw
 * strings meant the guard recognised one of them: paste production's pooled URL
 * into a preview environment and the strings differ, the guard concludes "not
 * production", and the deployment reads and writes production exactly as it did
 * before this file existed. That is not a remote possibility — Neon's console
 * hands out the pooled string by default, so it is the likelier of the two to
 * be in someone's clipboard.
 *
 * Normalizing can only make the guard refuse more, never less, and that is the
 * safe direction to be wrong in: an over-refusal is a deployment that will not
 * start, which someone sees immediately, while an under-refusal is production
 * data being written by a preview deployment, which nobody saw for days.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

/** Vercel's own name for the environment a deployment was built for. */
const PRODUCTION_ENVIRONMENT = "production";

/** What Neon appends to an endpoint id to name that database's pooled host. */
const POOLED_ENDPOINT_SUFFIX = "-pooler";

export interface DeploymentDatabaseCheck {
  /**
   * `VERCEL_ENV` — "production", "preview", or "development" on a Vercel
   * deployment, and absent everywhere else. Absence is the local case: a
   * developer machine, a database test, a CI job with its own throwaway
   * container. None of those are deployments and none are governed here.
   */
  readonly deploymentEnvironment: string | undefined;
  /** The host `DATABASE_URL` resolves to, already parsed out by the caller. */
  readonly databaseHost: string;
  /**
   * Reads `PRODUCTION_DATABASE_HOST` — the operator's statement of where
   * production lives. Non-secret: it is a hostname, and a value nobody can
   * read back cannot be audited.
   *
   * A function rather than a value, and that is load-bearing. Production never
   * consults this variable, so production must not be able to fail on it
   * either: a stray newline pasted into it would otherwise stop production
   * opening database connections through a guard that has nothing to say about
   * production. Reading it lazily keeps the blast radius to the deployments the
   * check actually governs.
   */
  readonly readExpectedProductionHost: () => string | undefined;
}

const deploymentEnvironmentConfig: Config.Config<string | undefined> =
  optionalString({
    name: "VERCEL_ENV",
    requirements: [noSurroundingWhitespace()],
    emptyValue: "absent",
  });

const expectedProductionHostConfig: Config.Config<string | undefined> =
  optionalString({
    name: "PRODUCTION_DATABASE_HOST",
    requirements: [noSurroundingWhitespace()],
    // An entry set to "" states nothing about where production is, so it is
    // treated as unset and refused below rather than compared against.
    emptyValue: "absent",
  });

/**
 * Refuse unless this deployment is allowed to use the database it is pointed
 * at. Takes the host rather than the connection string, so the credential has
 * no route into a message this throws — the caller has already unwrapped it and
 * is the one place that holds it.
 *
 * Fail-closed in the direction that matters. A deployment that cannot tell
 * whether its database is production's is refused, because the deployment
 * nobody configured is the one most likely to be pointed somewhere it should
 * not be. The owner settled that on 2026-08-25 — refuse rather than warn, even
 * when the variable is simply absent — and it mirrors the migration gate, which
 * refuses outright when the same variable is unset.
 *
 * It deliberately says nothing about production's own database. Whether
 * production is pointed where it should be is a different question with a
 * different answer, and a guard that grew to cover both would have to be
 * loosened for the case it was built to catch.
 */
export function assertDeploymentDatabaseAllowed(
  check: DeploymentDatabaseCheck,
): void {
  const environment: string = check.deploymentEnvironment?.trim() ?? "";
  if (environment === "") {
    return;
  }
  if (environment === PRODUCTION_ENVIRONMENT) {
    return;
  }

  const expectedHost: string = check.readExpectedProductionHost()?.trim() ?? "";
  if (expectedHost === "") {
    throw new Error(
      `Refusing to serve: this is a ${JSON.stringify(environment)} deployment and PRODUCTION_DATABASE_HOST is unset, so nothing here can tell whether DATABASE_URL points at production. Set it in this environment's Vercel scope — see docs/secrets.md.`,
    );
  }

  if (sameDatabaseHost(check.databaseHost, expectedHost)) {
    throw new Error(
      `Refusing to serve: this is a ${JSON.stringify(environment)} deployment, but DATABASE_URL points at host "${check.databaseHost}", which PRODUCTION_DATABASE_HOST names as production (the two are the same database whether or not either spells the pooled endpoint). A deployment that is not production must not read or write production's database — give this environment its own.`,
    );
  }
}

/**
 * Whether two hostnames name the same database, treating Neon's pooled and
 * direct spellings as the one database they are.
 *
 * Deliberately narrow. It normalizes the one documented suffix and nothing
 * else: not case, which no evidence here suggests varies and which would widen
 * the guard on a second axis for no observed reason, and not any other part of
 * the name. Everything outside the endpoint id is still compared exactly, so a
 * host that merely ends in `-pooler` somewhere else cannot collide with
 * production, and the existing "not a prefix of it" property is untouched.
 */
function sameDatabaseHost(host: string, expectedHost: string): boolean {
  return withoutPooledSuffix(host) === withoutPooledSuffix(expectedHost);
}

/** `ep-x-pooler.rest` and `ep-x.rest` both become `ep-x.rest`. */
function withoutPooledSuffix(host: string): string {
  const separator: number = host.indexOf(".");
  const endpoint: string = separator === -1 ? host : host.slice(0, separator);
  const rest: string = separator === -1 ? "" : host.slice(separator);
  return endpoint.endsWith(POOLED_ENDPOINT_SUFFIX)
    ? `${endpoint.slice(0, -POOLED_ENDPOINT_SUFFIX.length)}${rest}`
    : host;
}

/** Which environment this deployment was built for, if it is one. */
export function getDeploymentEnvironment(): string | undefined {
  return readDeploymentValue(
    deploymentEnvironmentConfig,
    processConfigProvider(),
  );
}

/** Where the operator says production lives. Read only when it is needed. */
export function getExpectedProductionHost(): string | undefined {
  return readDeploymentValue(
    expectedProductionHostConfig,
    processConfigProvider(),
  );
}

/**
 * The same two reads against a supplied record. Pure, so every refusal above is
 * an ordinary unit test rather than something only a deployment can show.
 */
export function parseDeploymentEnvironment(
  env: NodeJS.ProcessEnv,
): string | undefined {
  return readDeploymentValue(
    deploymentEnvironmentConfig,
    envConfigProvider(env),
  );
}

export function parseExpectedProductionHost(
  env: NodeJS.ProcessEnv,
): string | undefined {
  return readDeploymentValue(
    expectedProductionHostConfig,
    envConfigProvider(env),
  );
}

function readDeploymentValue(
  config: Config.Config<string | undefined>,
  provider: ConfigProvider.ConfigProvider,
): string | undefined {
  return readConfig(config, {
    provider,
    failure: (issues: string) =>
      `Invalid deployment environment — ${issues}. See docs/secrets.md.`,
  });
}
