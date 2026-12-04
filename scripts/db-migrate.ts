import { spawn } from "node:child_process";
import process from "node:process";

import { Pool } from "pg";

import { PGVECTOR_EXTENSION_SQL } from "../app/lib/db/node-postgres-migrate.server";

/**
 * The one entry point for applying migrations with drizzle-kit — `pnpm
 * db:migrate` locally and in the `migration-validation` job, and the first
 * step of `pnpm test:db`.
 *
 * It exists because the committed migrations depend on one statement they
 * cannot carry: drizzle-kit generates `vector` columns but has no syntax for
 * `CREATE EXTENSION`, and hand-written migrations are not allowed
 * (rules/db.md). Running the idempotent extension statement here — and in the
 * node-postgres transport the preview, rehearsal, and production jobs share —
 * keeps "migrations apply from nothing" true at every entry point, including
 * a developer's own empty database. `scripts/db-migrate.test.ts` pins this
 * wiring so `db:migrate` cannot silently drift back to bare drizzle-kit.
 */

const databaseUrl = process.env["DATABASE_URL"];

if (databaseUrl === undefined || databaseUrl.trim() === "") {
  console.error(
    "DATABASE_URL is not set, and pnpm db:migrate needs it. The value is a credential fetched from Bitwarden per-process, so run this through a bws run -- prefix — docs/secrets.md says how. The BWS value is the development database; the production URL must never be supplied to a local command.",
  );
  process.exit(1);
}

const extensionPool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  await extensionPool.query(PGVECTOR_EXTENSION_SQL);
} finally {
  await extensionPool.end();
}

const exitCode = await new Promise<number | null>((resolve, reject) => {
  const child = spawn("pnpm", ["exec", "drizzle-kit", "migrate"], {
    stdio: "inherit",
  });

  child.on("error", reject);
  child.on("close", resolve);
});

if (exitCode !== 0) {
  console.error("pnpm exec drizzle-kit migrate failed");
  process.exit(exitCode ?? 1);
}
