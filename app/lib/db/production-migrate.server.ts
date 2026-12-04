/**
 * The fail-closed gate in front of every production migration (invariant 11 in
 * docs/AGENTS.md). The `production-migration` job in `.gitlab-ci.yml` is the
 * only thing that runs `pnpm db:migrate:prod`, and this module is what makes
 * that sentence enforceable rather than aspirational: the CLI refuses to
 * migrate unless every signal below says it is that job.
 *
 * Adapted from `growth-team-analytics`'s `production-deploy.server.ts`, with
 * two deliberate changes. The environment signals are GitLab's rather than
 * Vercel's, because this repository's Vercel build never migrates (D1/GT-4 —
 * `scripts/check-vercel-deploy-config.mjs` holds that inversion). And the
 * production-host allowlist is not committed: the expected host arrives as the
 * `PRODUCTION_DATABASE_HOST` CI/CD variable set beside `DATABASE_URL`, so the
 * gate still refuses a connection string that points anywhere unexpected —
 * a wrong paste, another project's database, a future development branch —
 * without this repository recording infrastructure hostnames it has no other
 * reason to know. Committing the literal host here remains a one-line
 * hardening if the operator ever wants the repository to pin it too.
 *
 * Unlike the reference there is no "skip" outcome. Its gate guarded a build
 * step that legitimately runs in non-production contexts; this one guards a
 * job that exists only to migrate production, so every unmet condition is a
 * refusal, loudly, with the failing signal named.
 */

const PRODUCTION_BRANCH = "main";

export interface ProductionMigrateContext {
  /** The connection string the migration would run against. */
  databaseUrl: string | undefined;
  /** `PRODUCTION_DATABASE_HOST` — the operator's statement of where production lives. */
  expectedDatabaseHost: string | undefined;
  /** `GITLAB_CI` — "true" inside any GitLab CI job. */
  gitlabCi: string | undefined;
  /** `CI_PIPELINE_SOURCE` — "push" for the pipeline a merge to `main` creates. */
  pipelineSource: string | undefined;
  /** `CI_COMMIT_BRANCH` — set only on branch pipelines. */
  commitBranch: string | undefined;
  /** `CI_COMMIT_REF_PROTECTED` — "true" when the ref is protected in GitLab. */
  refProtected: string | undefined;
  /** `CI_JOB_MANUAL` — "true" when a person pressed play on this job. */
  jobManual: string | undefined;
}

export type AllowedProductionMigrateContext = ProductionMigrateContext & {
  databaseUrl: string;
};

/** Reads the gate's signals out of a process environment. */
export function buildProductionMigrateContext(
  env: Record<string, string | undefined>,
): ProductionMigrateContext {
  return {
    databaseUrl: env["DATABASE_URL"],
    expectedDatabaseHost: env["PRODUCTION_DATABASE_HOST"],
    gitlabCi: env["GITLAB_CI"],
    pipelineSource: env["CI_PIPELINE_SOURCE"],
    commitBranch: env["CI_COMMIT_BRANCH"],
    refProtected: env["CI_COMMIT_REF_PROTECTED"],
    jobManual: env["CI_JOB_MANUAL"],
  };
}

/**
 * Throws unless every signal says this is the manual production-migration job
 * on protected `main`, pointed at the database the operator named. The checks
 * run in blame order: the message for the first unmet condition is the one an
 * operator can act on without reading this file.
 */
export function assertProductionMigrationAllowed(
  context: ProductionMigrateContext,
): asserts context is AllowedProductionMigrateContext {
  if (context.gitlabCi !== "true") {
    throw new Error(
      "Refusing production migration: not running inside GitLab CI (GITLAB_CI is unset). Production schema changes happen only through the gated pipeline job — see docs/AGENTS.md invariant 11.",
    );
  }

  if (context.pipelineSource !== "push") {
    throw new Error(
      `Refusing production migration: CI_PIPELINE_SOURCE must be "push" (the pipeline a merge to ${PRODUCTION_BRANCH} creates), received ${JSON.stringify(context.pipelineSource)}.`,
    );
  }

  if (context.commitBranch !== PRODUCTION_BRANCH) {
    throw new Error(
      `Refusing production migration: CI_COMMIT_BRANCH must equal "${PRODUCTION_BRANCH}", received ${JSON.stringify(context.commitBranch)}.`,
    );
  }

  if (context.refProtected !== "true") {
    throw new Error(
      `Refusing production migration: CI_COMMIT_REF_PROTECTED is ${JSON.stringify(context.refProtected)}, so "${PRODUCTION_BRANCH}" is not a protected ref in this GitLab project. Protect it before migrating production from it.`,
    );
  }

  if (context.jobManual !== "true") {
    throw new Error(
      'Refusing production migration: CI_JOB_MANUAL is not "true". This job only runs when a person starts it; a pipeline must never migrate production on its own.',
    );
  }

  const expectedHost = context.expectedDatabaseHost?.trim() ?? "";
  if (expectedHost === "") {
    throw new Error(
      "Refusing production migration: PRODUCTION_DATABASE_HOST is unset or empty. Set it as a CI/CD variable beside DATABASE_URL — it is the second, independent statement of where production lives, and without it a mispasted connection string would be trusted.",
    );
  }

  const databaseHost = parseDatabaseHost(context.databaseUrl);
  if (databaseHost !== expectedHost) {
    throw new Error(
      `Refusing production migration: DATABASE_URL points at host "${databaseHost}", but PRODUCTION_DATABASE_HOST names "${expectedHost}". The two must agree exactly; fix whichever variable is wrong.`,
    );
  }
}

export interface ProductionMigrateDependencies {
  migrate: (databaseUrl: string) => Promise<void>;
  log: (message: string) => void;
}

/** The gate, then the migration — never the second without the first. */
export async function runProductionMigration(
  context: ProductionMigrateContext,
  dependencies: ProductionMigrateDependencies,
): Promise<void> {
  assertProductionMigrationAllowed(context);
  dependencies.log(
    "[db-migrate-prod] Gate passed: manual job on protected main, database host confirmed.",
  );
  dependencies.log(
    "[db-migrate-prod] Applying pending production database migrations.",
  );
  await dependencies.migrate(context.databaseUrl);
  dependencies.log("[db-migrate-prod] Production migration completed.");
}

function parseDatabaseHost(databaseUrl: string | undefined): string {
  if (databaseUrl === undefined || databaseUrl === "") {
    throw new Error(
      "Refusing production migration: DATABASE_URL is unset or empty.",
    );
  }

  try {
    return new URL(databaseUrl).hostname;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Refusing production migration: DATABASE_URL is not a parseable URL (${message}).`,
      { cause: error },
    );
  }
}
