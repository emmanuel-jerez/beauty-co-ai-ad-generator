import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { migrateProductionWithNodePostgres } from "../app/lib/db/node-postgres-migrate.server";
import {
  buildMigrationRehearsalContext,
  cleanupMigrationRehearsal,
  runMigrationRehearsal,
} from "./migration-rehearsal";
import { redactSecrets } from "./neon-api";

/**
 * `pnpm db:rehearse` / `pnpm db:rehearse:cleanup` — the two halves of the
 * `migration-rehearsal` job in `.gitlab-ci.yml`, and nothing else's entry
 * point. Everything that makes the rehearsal safe lives in
 * `scripts/migration-rehearsal.ts` and is unit-tested there; this script only
 * wires it to the real environment, `fetch`, the node-postgres migration
 * transport the gated production job also uses, and a state file that carries
 * the created branch id from `script` to `after_script`. Run anywhere but a
 * `main` pipeline it refuses before any Neon call — the same fail-closed
 * shape as `production-migrate-cli.ts`.
 */

/** Holds only the ephemeral branch id — never a connection URI or key. */
const STATE_FILE = ".migration-rehearsal-branch.json";

function saveBranchId(branchId: string): void {
  writeFileSync(STATE_FILE, `${JSON.stringify({ branchId })}\n`);
}

function loadBranchId(): string | undefined {
  if (!existsSync(STATE_FILE)) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "branchId" in parsed &&
    typeof parsed.branchId === "string" &&
    parsed.branchId !== ""
  ) {
    return parsed.branchId;
  }
  throw new Error(
    `${STATE_FILE} exists but holds no branch id; delete the branch by hand in the Neon console or let its expires_at TTL remove it.`,
  );
}

function clearBranchId(): void {
  rmSync(STATE_FILE, { force: true });
}

function log(message: string): void {
  console.log(message);
}

async function main(): Promise<void> {
  const mode: string | undefined = process.argv[2];
  const context = buildMigrationRehearsalContext(process.env);

  if (mode === "run") {
    await runMigrationRehearsal(context, {
      fetchImpl: fetch,
      migrate: migrateProductionWithNodePostgres,
      log,
      saveBranchId,
      now: (): Date => new Date(),
      sleep: (milliseconds: number): Promise<void> => sleep(milliseconds),
    });
    return;
  }

  if (mode === "cleanup") {
    await cleanupMigrationRehearsal(context, {
      fetchImpl: fetch,
      log,
      loadBranchId,
      clearBranchId,
    });
    return;
  }

  throw new Error(
    `Usage: tsx scripts/migration-rehearsal-cli.ts <run|cleanup> — received ${JSON.stringify(mode)}.`,
  );
}

const entryArg: string | undefined = process.argv[1];
const isDirectCliEntry: boolean =
  entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href;

if (isDirectCliEntry) {
  void main().catch((error: unknown) => {
    const message: string =
      error instanceof Error ? error.message : String(error);
    // The module never puts a secret in a message; this is the belt for
    // anything a lower layer threw before the module could wrap it.
    console.error(
      `[migration-rehearsal] ${redactSecrets(message, [process.env["NEON_API_KEY"]])}`,
    );
    process.exit(1);
  });
}
