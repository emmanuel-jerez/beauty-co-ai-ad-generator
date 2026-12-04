/**
 * Build-time guard for the database-test startup contract. Runs from
 * `pnpm build`, so `.husky/pre-push` reaches it on every push. Pure static
 * analysis: it reads repository files and the Drizzle schema, never a database
 * or an environment variable.
 *
 * See `scripts/db-test-entry-point-checks.ts` for what each check enforces.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process, { stderr, stdout } from "node:process";
import { fileURLToPath } from "node:url";

import * as schema from "../app/lib/db/schema";
import { DB_TEST_SWEEP_TARGETS, DB_TEST_SWEPT_TABLES } from "./db-test-sweep";
import {
  findDbConfigInvocationViolations,
  findDbScriptViolations,
  findEmptyInputViolations,
  findSweepCoverageViolations,
  findSweepSchemaViolations,
  indexSchemaTables,
  type ScannedFile,
} from "./db-test-entry-point-checks";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/**
 * Executable surfaces only. Prose that names the db vitest config — the
 * README, the testing rule file, the `vite.config.ts` comment — is a
 * documentation concern and is deliberately out of scan scope.
 *
 * `.gitlab-ci.yml` is in scope because it is executable: a pipeline job is as
 * capable of running vitest against the database config as a package script is,
 * and the delivery-pipeline MR is exactly when someone hand-writes a stage that
 * runs tests.
 */
const SCANNED_ROOTS = ["package.json", ".gitlab-ci.yml", ".husky", "scripts"];

/** Husky's own generated shims; not a surface anyone edits. */
const SKIPPED_DIRECTORIES = new Set(["_", "node_modules"]);

function toRepoPath(absolutePath: string): string {
  return path.relative(repoRoot, absolutePath).split(path.sep).join("/");
}

function walkFiles(root: string): string[] {
  const entries = readdirSync(root, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const entryPath = path.join(root, entry.name);
    if (!entry.isDirectory()) {
      return [entryPath];
    }
    return SKIPPED_DIRECTORIES.has(entry.name) ? [] : walkFiles(entryPath);
  });
}

function readScannedFiles(roots: ReadonlyArray<string>): ScannedFile[] {
  return roots
    .flatMap((root) => {
      // Ask the filesystem rather than inferring from the name: a root list
      // that mixes files and directories is the normal case, and guessing by
      // extension broke the first time a non-`.json` file was added.
      const absoluteRoot = path.join(repoRoot, root);
      return statSync(absoluteRoot).isDirectory()
        ? walkFiles(absoluteRoot)
        : [absoluteRoot];
    })
    .map((absolutePath) => ({
      path: toRepoPath(absolutePath),
      content: readFileSync(absolutePath, "utf8"),
    }));
}

function readDbTestFiles(): ScannedFile[] {
  return walkFiles(path.join(repoRoot, "app"))
    .filter(
      (file) => file.endsWith(".db.test.ts") || file.endsWith(".db.test.tsx"),
    )
    .map((absolutePath) => ({
      path: toRepoPath(absolutePath),
      content: readFileSync(absolutePath, "utf8"),
    }));
}

function readPackageScripts(): ReadonlyMap<string, string> {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(repoRoot, "package.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || !("scripts" in parsed)) {
    throw new Error("package.json has no scripts object.");
  }
  const { scripts } = parsed;
  if (typeof scripts !== "object" || scripts === null) {
    throw new Error("package.json scripts must be an object.");
  }
  return new Map(
    Object.entries(scripts).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

function main(): void {
  const scripts = readPackageScripts();
  const scannedFiles = readScannedFiles(SCANNED_ROOTS);
  const dbTestFiles = readDbTestFiles();
  const { byTableName, tableNamesByExport } = indexSchemaTables(schema);

  const violations = [
    ...findEmptyInputViolations({
      scannedFiles: scannedFiles.length,
      dbTestFiles: dbTestFiles.length,
      schemaTables: byTableName.size,
      sweepTargets: DB_TEST_SWEEP_TARGETS.length,
    }),
    ...findDbScriptViolations(scripts),
    ...findDbConfigInvocationViolations(scannedFiles),
    ...findSweepSchemaViolations(DB_TEST_SWEEP_TARGETS, byTableName),
    ...findSweepCoverageViolations(
      dbTestFiles,
      tableNamesByExport,
      DB_TEST_SWEPT_TABLES,
    ),
  ];

  if (violations.length > 0) {
    for (const violation of violations) {
      stderr.write(`db-test-entry-points: ${violation}\n`);
    }
    process.exitCode = 1;
    return;
  }

  stdout.write(
    `Verified db test entry points: ${scannedFiles.length} executable files scanned, ${DB_TEST_SWEEP_TARGETS.length} sweep targets resolved against the schema, ${dbTestFiles.length} db suites checked for sweep coverage.\n`,
  );
}

main();
