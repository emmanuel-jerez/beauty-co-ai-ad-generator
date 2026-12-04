import { pathToFileURL } from "node:url";

import { migrateProductionWithNodePostgres } from "../app/lib/db/node-postgres-migrate.server";
import {
  buildPreviewDatabaseContext,
  redactPreviewDatabaseSecrets,
} from "./preview-database";
import { runPreviewMigration } from "./preview-migration";

/**
 * `pnpm db:migrate:preview` — the `preview-migration` job in `.gitlab-ci.yml`,
 * and nothing else's entry point. Every refusal that makes this safe lives in
 * `scripts/preview-database.ts` and `scripts/preview-migration.ts` and is
 * unit-tested there; this script only wires them to the real environment,
 * `fetch`, and the node-postgres migration transport the gated production job
 * and the rehearsal also use. Run anywhere but a `main` pipeline it refuses
 * before any Neon call — the same fail-closed shape as
 * `preview-database-cli.ts` and `migration-rehearsal-cli.ts`.
 */

async function main(): Promise<void> {
  await runPreviewMigration(buildPreviewDatabaseContext(process.env), {
    fetchImpl: fetch,
    migrate: migrateProductionWithNodePostgres,
    log: (message: string): void => {
      console.log(message);
    },
  });
}

const entryArg: string | undefined = process.argv[1];
const isDirectCliEntry: boolean =
  entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href;

if (isDirectCliEntry) {
  void main().catch((error: unknown) => {
    const message: string =
      error instanceof Error ? error.message : String(error);
    // The module redacts the connection string out of migration failures and
    // never puts the key in a message; this is the belt for anything a lower
    // layer threw before either module could wrap it. No resolved URL is
    // available on this path, so the key is what there is to redact.
    console.error(
      `[preview-migration] ${redactPreviewDatabaseSecrets(
        message,
        buildPreviewDatabaseContext(process.env),
        undefined,
      )}`,
    );
    process.exit(1);
  });
}
