import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { MigrationConfig } from "drizzle-orm/migrator";
import { Pool } from "pg";

/**
 * The production migration transport is selected by imports, before any
 * connection can open: `pg` plus Drizzle's node-postgres migrator. There is no
 * driver discovery, child process, stdout heuristic, or fallback path here.
 * A missing or incompatible node-postgres dependency therefore fails while
 * this module loads, before `migrateProductionWithNodePostgres` can construct a
 * pool or execute DDL.
 */

const MAX_POOL_CONNECTIONS = 1;
const CONNECTION_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 10_000;

export const PRODUCTION_MIGRATIONS_FOLDER = fileURLToPath(
  new URL("./migrations", import.meta.url),
);

/**
 * The one extension the committed migrations depend on and cannot create for
 * themselves: drizzle-kit generates `vector` columns (migration 0008's
 * semantic fingerprints, product brief §15.6/§27.13) but has no syntax for
 * `CREATE EXTENSION`, and hand-writing a migration is not allowed
 * (rules/db.md). So every migration entry point runs this statement first,
 * through exactly two code paths: this transport, which the preview,
 * rehearsal, and production jobs share, and `scripts/db-migrate.ts`, which
 * `pnpm db:migrate`, the `migration-validation` job, and `pnpm test:db`'s
 * first step all invoke — `scripts/db-migrate.test.ts` pins that wiring.
 * Production is not an exception to invariant 11: the gated
 * `production-migration` job is still the only path that executes it there.
 * `IF NOT EXISTS` makes it idempotent, and Neon allowlists pgvector for the
 * database owner, so no elevated role is involved.
 */
export const PGVECTOR_EXTENSION_SQL = 'CREATE EXTENSION IF NOT EXISTS "vector"';

export interface NodePostgresMigrationConnection<Database> {
  database: Database;
  close: () => Promise<void>;
}

export interface NodePostgresMigrationDependencies<Database> {
  open: (databaseUrl: string) => NodePostgresMigrationConnection<Database>;
  /** Creates required extensions so `apply` runs against a capable database. */
  prepare: (database: Database) => Promise<void>;
  apply: (database: Database, config: MigrationConfig) => Promise<void>;
}

/** Applies the committed migrations and always releases the dedicated pool. */
export async function runNodePostgresMigration<Database>(
  databaseUrl: string,
  dependencies: NodePostgresMigrationDependencies<Database>,
): Promise<void> {
  const connection = dependencies.open(databaseUrl);
  try {
    await dependencies.prepare(connection.database);
    await dependencies.apply(connection.database, {
      migrationsFolder: PRODUCTION_MIGRATIONS_FOLDER,
    });
  } finally {
    await connection.close();
  }
}

function openNodePostgresConnection(
  databaseUrl: string,
): NodePostgresMigrationConnection<NodePgDatabase> {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: MAX_POOL_CONNECTIONS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
  });

  return {
    database: drizzle({ client: pool }),
    close: async (): Promise<void> => {
      await pool.end();
    },
  };
}

const nodePostgresDependencies: NodePostgresMigrationDependencies<NodePgDatabase> =
  {
    open: openNodePostgresConnection,
    prepare: async (database: NodePgDatabase): Promise<void> => {
      await database.execute(sql.raw(PGVECTOR_EXTENSION_SQL));
    },
    apply: migrate,
  };

/**
 * The only production-capable migration implementation. Its dependencies are
 * closed over here so a caller cannot select another database transport.
 */
export async function migrateProductionWithNodePostgres(
  databaseUrl: string,
): Promise<void> {
  await runNodePostgresMigration(databaseUrl, nodePostgresDependencies);
}
