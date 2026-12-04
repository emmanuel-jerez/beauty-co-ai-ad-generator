import { pathToFileURL } from "node:url";

import { Client } from "pg";

import { redactPreviewDatabaseSecrets } from "./preview-database";
import {
  assertPreviewWriteLanded,
  buildPreviewWriteProofContext,
  markPreviewWrite,
  type PreviewWriteQueryResult,
  type PreviewWriteStatement,
} from "./preview-write-proof";

/**
 * `pnpm preview:write-marker` / `pnpm preview:write-proof` — the two halves of
 * the `preview-write-marker` and `preview-write-proof` jobs in `.gitlab-ci.yml`,
 * and nothing else's entry point. Everything that makes them safe lives in
 * `scripts/preview-write-proof.ts` and is unit-tested there; this script only
 * wires them to the real environment, `fetch`, and a single-statement
 * node-postgres connection. Run anywhere but a `main` pipeline they refuse
 * before any Neon call — the same fail-closed shape as
 * `preview-migration-cli.ts` and `migration-rehearsal-cli.ts`.
 *
 * `pg` rather than the serverless driver, and a `Client` rather than a `Pool`:
 * this is one statement in a CI job, the same transport the preview migration
 * that ran moments earlier used, and a pool would only add an idle socket to
 * close.
 */

const CONNECTION_TIMEOUT_MS = 10_000;
const STATEMENT_TIMEOUT_MS = 15_000;
/**
 * The marker job runs after `preview-migration` finishes, so no migration
 * should be holding a lock on `users` — but a job that waits 15 minutes on one
 * and then times out is a worse answer than a job that says it could not get
 * the row.
 */
const LOCK_TIMEOUT_MS = 10_000;

async function query(
  databaseUrl: string,
  statement: PreviewWriteStatement,
): Promise<PreviewWriteQueryResult> {
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    lock_timeout: LOCK_TIMEOUT_MS,
  });
  await client.connect();
  try {
    const result = await client.query(statement.text, [...statement.values]);
    return { rowCount: result.rowCount ?? 0, rows: result.rows };
  } finally {
    await client.end();
  }
}

function log(message: string): void {
  console.log(message);
}

async function main(): Promise<void> {
  const mode: string | undefined = process.argv[2];
  const context = buildPreviewWriteProofContext(process.env);
  const dependencies = { fetchImpl: fetch, query, log };

  if (mode === "mark") {
    await markPreviewWrite(context, dependencies);
    return;
  }

  if (mode === "prove") {
    await assertPreviewWriteLanded(context, dependencies);
    return;
  }

  throw new Error(
    `Usage: tsx scripts/preview-write-proof-cli.ts <mark|prove> — received ${JSON.stringify(mode)}.`,
  );
}

const entryArg: string | undefined = process.argv[1];
const isDirectCliEntry: boolean =
  entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href;

if (isDirectCliEntry) {
  void main().catch((error: unknown) => {
    const message: string =
      error instanceof Error ? error.message : String(error);
    // The module redacts the connection string out of driver failures and never
    // puts the key in a message; this is the belt for anything a lower layer
    // threw before the module could wrap it. No resolved URL is available on
    // this path, so the key is what there is to redact.
    console.error(
      `[preview-write-proof] ${redactPreviewDatabaseSecrets(
        message,
        buildPreviewWriteProofContext(process.env),
        undefined,
      )}`,
    );
    process.exit(1);
  });
}
