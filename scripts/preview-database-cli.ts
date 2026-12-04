import { chmodSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  buildPreviewDatabaseContext,
  redactPreviewDatabaseSecrets,
  resolvePreviewDatabaseUrl,
} from "./preview-database";

/**
 * `pnpm preview:database-url <file>` — the first half of the `deploy-preview`
 * job in `.gitlab-ci.yml`, and nothing else's entry point. Every refusal that
 * makes this safe lives in `scripts/preview-database.ts` and is unit-tested
 * there; this script only wires it to the real environment, `fetch`, and a
 * file.
 *
 * A file, rather than stdout, because the value is a credential and stdout is
 * shared with whatever else a package-script runner decides to print. The job
 * reads the file into a shell variable and deletes it; GitLab echoes the
 * literal source line of each command, never its expansion, so the connection
 * string reaches the Vercel CLI without reaching the log.
 *
 * Run anywhere but a `main` pipeline it refuses before any Neon call — the same
 * fail-closed shape as `migration-rehearsal-cli.ts` and
 * `production-migrate-cli.ts`.
 */

async function main(): Promise<void> {
  const outputPath: string | undefined = process.argv[2];
  if (outputPath === undefined || outputPath === "") {
    throw new Error(
      "Usage: tsx scripts/preview-database-cli.ts <output-file> — the file the resolved connection string is written to.",
    );
  }

  const context = buildPreviewDatabaseContext(process.env);
  const databaseUrl = await resolvePreviewDatabaseUrl(context, {
    fetchImpl: fetch,
    log: (message: string): void => {
      console.log(message);
    },
  });

  // Owner-only, and no trailing newline: the job substitutes this file's exact
  // bytes into `-e DATABASE_URL=…`, so anything extra would travel with it.
  // `mode` applies only when the file is created, so the chmod is what makes
  // the permission true rather than merely usual.
  writeFileSync(outputPath, databaseUrl, { mode: 0o600 });
  chmodSync(outputPath, 0o600);
  console.log(
    `[preview-database] Wrote the preview connection string to ${outputPath}; the job deletes it after reading.`,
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
    // anything a lower layer threw before the module could wrap it. The
    // resolved URL is unavailable on this path by construction — a throw means
    // there is none — so the key is what there is to redact.
    console.error(
      `[preview-database] ${redactPreviewDatabaseSecrets(
        message,
        buildPreviewDatabaseContext(process.env),
        undefined,
      )}`,
    );
    process.exit(1);
  });
}
