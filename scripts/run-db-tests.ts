import { spawn } from "node:child_process";
import process from "node:process";

import { Pool } from "@neondatabase/serverless";

import { withDbTestRunLock } from "./db-test-run-lock";
import { sweepDbTestLeftovers } from "./db-test-sweep";

/**
 * The one entry point for database tests. Three things have to happen before
 * vitest starts, in this order, and every one of them has been forgotten by
 * someone running vitest directly:
 *
 * 1. Hold a database-scoped advisory lock for the complete run, so another
 *    worktree cannot migrate or sweep this process's fixtures concurrently.
 * 2. Apply migrations through `pnpm db:migrate`, so the suite tests the
 *    schema in the repository rather than whatever the database happened to
 *    be left at — and so the pgvector extension the migrations depend on
 *    exists first (`scripts/db-migrate.ts` owns that statement).
 * 3. Sweep the reserved namespace, so an aborted previous run cannot fail this
 *    one with unique-constraint collisions.
 * 4. Run vitest against the db config, which is serial by design because every
 *    file shares one development database.
 *
 * `scripts/check-db-test-entry-points.ts` fails `pnpm build` when another
 * script or hook points vitest at the db config instead of coming through
 * here. Extra arguments are forwarded to vitest verbatim, so a future subset
 * entry point (`test:db:<area>`) selects its files through this script.
 */

const databaseUrl = process.env["DATABASE_URL"];

if (databaseUrl === undefined || databaseUrl.trim() === "") {
  console.error(
    "DATABASE_URL is not set, and pnpm test:db needs it. The value is a credential fetched from Bitwarden per-process, so run this through a bws run -- prefix — docs/secrets.md says how. The BWS value must be the development database: this suite migrates it and deletes every row in its db_test namespace. Never supply the production URL to a local command.",
  );
  process.exit(1);
}

const vitestArgs = process.argv.slice(2);

async function run(command: string, args: string[]): Promise<void> {
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });

    child.on("error", reject);
    child.on("close", resolve);
  });

  if (exitCode !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${exitCode ?? 1}`,
    );
  }
}

const lockPool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const lockClient = await lockPool.connect();
  await withDbTestRunLock(lockClient, async () => {
    await run("pnpm", ["db:migrate"]);
    await sweepDbTestLeftovers(databaseUrl);
    // This is the one file allowed to name the db config; the entry-point check
    // excludes this path by name and reports every other executable that does.
    await run("pnpm", [
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.db.config.ts",
      ...vitestArgs,
    ]);
  });
} finally {
  await lockPool.end();
}
