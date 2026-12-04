/**
 * Keeps the preview database's schema level with the committed migrations, in
 * the pipeline that commits them.
 *
 * The `preview` Neon branch was cloned from production on 2026-08-25 and is a
 * snapshot, not a follower: the manual `production-migration` job migrates
 * production and nothing else, so left alone the branch would sit on that
 * day's schema forever. The first migration through the button would then
 * leave every later preview deployment failing on a missing column — a symptom
 * that reads like a code fault and is not one — and would block the button
 * itself, because `production-migration` needs `preview-smoke`. The
 * `preview-migration` job in `.gitlab-ci.yml` runs this module on every `main`
 * pipeline, before the smoke, so the smoke drives new code against the schema
 * that code expects.
 *
 * It runs unconditionally, for the reason `migration-rehearsal` already gives:
 * pending-ness is a property of the branch's schema, not of this merge's diff.
 * Drizzle's migrator applies only the journal entries newer than the branch's
 * newest applied one, in a single transaction, and no-ops cheaply otherwise —
 * so an ordinary merge costs one schema read, and a migration that fails
 * leaves the branch exactly where it was.
 *
 * Safety posture, in order of enforcement:
 *
 * - Every refusal is the resolver's (`scripts/preview-database.ts`): a push
 *   pipeline on protected `main` only, both Neon branch ids pinned and
 *   distinct, and a branch Neon describes as production's — the pinned id, the
 *   default branch, a protected branch, a root branch — refused before its
 *   connection string exists. This module adds no authority of its own: it
 *   migrates only what that resolver returned, and never holds a connection
 *   string the resolver refused to produce.
 * - The connection string stays in-process and is never logged; migration
 *   errors are redacted before they propagate, because `pg` error messages can
 *   embed connection details.
 * - Deliberately not here: resetting the branch from its parent. A reset is a
 *   complete overwrite, so it belongs to a person who has decided preview's
 *   data is stale or its schema is ahead of the committed set — README §
 *   Delivery describes that lever — and never to a job that runs on every
 *   merge.
 */

import { redactSecrets } from "./neon-api";
import {
  resolvePreviewDatabaseUrl,
  type PreviewDatabaseContext,
} from "./preview-database";

export interface PreviewMigrationDependencies {
  fetchImpl: typeof fetch;
  /** Applies the committed migrations to the URI the resolver returned. */
  migrate: (databaseUrl: string) => Promise<void>;
  log: (message: string) => void;
}

/**
 * Resolve, then migrate — never the second without the first. The resolver's
 * own log line names the branch and host, which is what an operator needs in
 * order to confirm from the job log that the branch being migrated is the one
 * preview deployments run on.
 */
export async function runPreviewMigration(
  context: PreviewDatabaseContext,
  dependencies: PreviewMigrationDependencies,
): Promise<void> {
  const databaseUrl = await resolvePreviewDatabaseUrl(context, {
    fetchImpl: dependencies.fetchImpl,
    log: dependencies.log,
  });

  dependencies.log(
    "[preview-migration] Applying the committed migrations to the preview branch; nothing pending is a no-op.",
  );

  try {
    await dependencies.migrate(databaseUrl);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // `pg` errors can embed the address they failed against; the connection
    // URI carries a credential, so it must not survive into the job log. The
    // unredacted original rides along as `cause` for a debugger; the CLI
    // prints only this top-level message.
    throw new Error(
      `Preview migration failed, so preview-smoke would have driven this commit against the old schema. Retry the job once — a connection timeout or a Neon fault fails it the same way. If it fails again, the rehearsal this job waited on applied the same migrations to a copy of production data, so the difference is preview's own state; README § Delivery describes the reset lever: ${redactSecrets(message, [databaseUrl, context.neonApiKey])}`,
      { cause: error },
    );
  }

  dependencies.log(
    "[preview-migration] Success: the preview branch carries every committed migration.",
  );
}
