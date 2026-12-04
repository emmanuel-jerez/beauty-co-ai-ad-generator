import { pathToFileURL } from "node:url";

import { migrateProductionWithNodePostgres } from "../app/lib/db/node-postgres-migrate.server";
import {
  buildProductionMigrateContext,
  runProductionMigration,
} from "../app/lib/db/production-migrate.server";

/**
 * `pnpm db:migrate:prod` — the one entry point allowed to migrate production,
 * and only from the manual `production-migration` job in `.gitlab-ci.yml`.
 * Everything that makes that safe lives in `app/lib/db/` and is unit-tested
 * there: the fail-closed gate (`production-migrate.server.ts`) and the explicit
 * node-postgres migration transport (`node-postgres-migrate.server.ts`). This
 * script only wires them to the real environment and stdout — the same
 * wiring-only role `run-db-tests.ts` plays for the database suite. Run from
 * anywhere but that job it refuses before opening a database connection, which
 * is also the cheap way to demonstrate the gate fails closed.
 */

async function main(): Promise<void> {
  await runProductionMigration(buildProductionMigrateContext(process.env), {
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
    console.error(`[db-migrate-prod] ${message}`);
    process.exit(1);
  });
}
