/**
 * Pure checks behind `scripts/check-db-test-entry-points.ts`. Every input
 * arrives as an argument — no file, schema, or database reads happen here — so
 * the executable owns all I/O and these stay unit-testable
 * (`scripts/db-test-entry-point-checks.test.ts`).
 *
 * What is enforced, and why it is worth a build step:
 *
 * 1. Every `test:db*` script goes through `scripts/run-db-tests.ts`, and no
 *    other executable surface points vitest at the db config. Anything else
 *    skips the migrate and the reserved-namespace sweep, so a run following an
 *    aborted run inherits its `db_test` rows and fails on unique-constraint
 *    collisions unrelated to the code under test.
 * 2. The sweep's hardcoded table/column names still exist in the schema. A
 *    rename otherwise turns every db run red at startup with a Postgres error
 *    that points at the sweep rather than at the rename.
 * 3. A `*.db.test.ts` suite writing reserved-namespace rows writes a swept
 *    table.
 */

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

import {
  DB_TEST_IDENTIFIER_PREFIX,
  type DbTestSweepTarget,
} from "./db-test-sweep";

export const DB_TEST_RUNNER_PATH = "scripts/run-db-tests.ts";
export const DB_TEST_SWEEP_PATH = "scripts/db-test-sweep.ts";

/**
 * Assembled at runtime rather than written out, because this module sits
 * inside the directory it scans and would otherwise report itself.
 */
export const DB_TEST_VITEST_CONFIG = ["vitest", "db", "config", "ts"].join(".");

/**
 * Files that may name the db vitest config: the one legitimate invoker, and
 * the guard's own sources. `*.test.*` files are excluded too — a true-positive
 * test for the scan needs the string as a fixture.
 */
const EXCLUDED_SCAN_PATHS: ReadonlySet<string> = new Set([
  DB_TEST_RUNNER_PATH,
  DB_TEST_SWEEP_PATH,
  "scripts/check-db-test-entry-points.ts",
  "scripts/db-test-entry-point-checks.ts",
]);

/**
 * Tables a `*.db.test.ts` suite may write in the reserved namespace without
 * the sweep listing them. Every entry must state why the sweep is not the
 * right tool; "the sweep is noisy" is not a reason. Empty today: every table
 * the schema declares is swept.
 */
export const UNSWEPT_TABLE_REASONS: ReadonlyMap<string, string> = new Map();

export type ScannedFile = {
  readonly path: string;
  readonly content: string;
};

/** A schema table as `getTableConfig` reports it: SQL names, not TS symbols. */
export type SchemaTable = {
  readonly name: string;
  readonly columns: ReadonlySet<string>;
};

export type SchemaTableIndex = {
  readonly byTableName: ReadonlyMap<string, SchemaTable>;
  readonly tableNamesByExport: ReadonlyMap<string, string>;
};

/**
 * Resolves the SQL names behind `app/lib/db/schema.ts` exports. Takes the
 * module namespace as an argument so this file imports no schema of its own.
 * Non-table exports (views, constants, types) are skipped rather than assumed
 * absent: `getTableConfig` throws on anything that is not a table.
 */
export function indexSchemaTables(
  schemaExports: Readonly<Record<string, unknown>>,
): SchemaTableIndex {
  const byTableName = new Map<string, SchemaTable>();
  const tableNamesByExport = new Map<string, string>();
  for (const [exportName, value] of Object.entries(schemaExports)) {
    if (!is(value, PgTable)) {
      continue;
    }
    const config = getTableConfig(value);
    byTableName.set(config.name, {
      name: config.name,
      columns: new Set(config.columns.map((column) => column.name)),
    });
    tableNamesByExport.set(exportName, config.name);
  }
  return { byTableName, tableNamesByExport };
}

export function isScannedPath(path: string): boolean {
  if (EXCLUDED_SCAN_PATHS.has(path)) {
    return false;
  }
  return !/(?:^|\/)[^/]+\.test\.[^/]+$/u.test(path);
}

export type ScanInputCounts = {
  readonly scannedFiles: number;
  readonly dbTestFiles: number;
  readonly schemaTables: number;
  readonly sweepTargets: number;
};

/**
 * Every check below reports nothing when it is given nothing, so a moved
 * directory or a renamed suffix would turn the whole guard into a no-op that
 * still exits 0. Fail instead: the counts are only ever zero because the
 * executable stopped finding the repository it is meant to read.
 */
export function findEmptyInputViolations(counts: ScanInputCounts): string[] {
  return Object.entries(counts)
    .filter(([, count]) => count === 0)
    .map(
      ([input]) =>
        `${input} resolved to nothing, so this check would pass without checking anything: the roots read by scripts/check-db-test-entry-points.ts no longer match the repository layout.`,
    );
}

/**
 * R1, first clause: the `test:db*` scripts themselves. Their shape is the
 * contract — `tsx scripts/run-db-tests.ts [files...]` — and it is easy to
 * break by adding a subset entry point that calls vitest directly.
 */
export function findDbScriptViolations(
  scripts: ReadonlyMap<string, string>,
): string[] {
  const violations: string[] = [];
  for (const [name, command] of scripts) {
    if (!name.startsWith("test:db")) {
      continue;
    }
    if (command.includes(DB_TEST_RUNNER_PATH)) {
      continue;
    }
    violations.push(
      `package.json script "${name}" does not run ${DB_TEST_RUNNER_PATH}, so it skips the Drizzle migrate and the reserved-namespace sweep and inherits an aborted run's ${DB_TEST_IDENTIFIER_PREFIX} rows. Command: ${command}`,
    );
  }
  return violations;
}

/**
 * R1, second clause: any other executable surface naming the db vitest
 * config. This matches the filename itself rather than a command spelling —
 * `vitest --config`, `vitest run --config`, `pnpm exec vitest`, and a spawn
 * args array are all the same mistake, and a check written against one of them
 * would pass on its own regression case. Prose is out of scope by
 * construction: only package.json, `.husky/*`, and `scripts/*` are scanned.
 */
export function findDbConfigInvocationViolations(
  files: ReadonlyArray<ScannedFile>,
): string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (!isScannedPath(file.path)) {
      continue;
    }
    const lines = file.content.split("\n");
    for (const [index, line] of lines.entries()) {
      if (!line.includes(DB_TEST_VITEST_CONFIG)) {
        continue;
      }
      violations.push(
        `${file.path}:${index + 1} names ${DB_TEST_VITEST_CONFIG}, which only ${DB_TEST_RUNNER_PATH} may do: running vitest against the db config directly skips the migrate and the reserved-namespace sweep. Line: ${line.trim()}`,
      );
    }
  }
  return violations;
}

/**
 * R2: the sweep interpolates its table and column names into raw SQL, so a
 * rename in `app/lib/db/schema.ts` fails every db run at startup. Catch it
 * here, at build time, where the message can name the rename.
 */
export function findSweepSchemaViolations(
  targets: ReadonlyArray<DbTestSweepTarget>,
  schemaTables: ReadonlyMap<string, SchemaTable>,
): string[] {
  const violations: string[] = [];
  for (const target of targets) {
    const table = schemaTables.get(target.table);
    if (table === undefined) {
      violations.push(
        `${DB_TEST_SWEEP_PATH} sweeps table "${target.table}", which app/lib/db/schema.ts does not define. Renaming a swept table without updating the sweep fails every db run at startup.`,
      );
      continue;
    }
    if (!table.columns.has(target.column)) {
      violations.push(
        `${DB_TEST_SWEEP_PATH} sweeps "${target.table}"."${target.column}", which app/lib/db/schema.ts does not define on that table. Renaming a swept column without updating the sweep fails every db run at startup.`,
      );
    }
  }
  return violations;
}

/**
 * Writes whose target is a schema table: `db.insert(users)` and
 * `db.insert(schema.users)` are the same mistake, so the optional namespace
 * qualifier is matched and discarded.
 */
const TABLE_WRITE_PATTERN =
  /\.(?:insert|update|delete)\(\s*(?:[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)/gu;

/**
 * R3: a suite writing a table the sweep does not list brings the aborted-run
 * problem back for that table. This is the check that will bite when a later
 * MR adds tables — audit and outbox rows next — and writes them from a db test
 * without extending the sweep.
 *
 * The signal is deliberately narrow: a file that mentions the reserved prefix,
 * and a write whose argument resolves to a schema table export. Writes routed
 * through a DAO are invisible here, so this is a floor rather than a proof —
 * false negatives are the safe direction for a check wired into `pnpm build`.
 */
export function findSweepCoverageViolations(
  dbTestFiles: ReadonlyArray<ScannedFile>,
  tableNamesBySchemaExport: ReadonlyMap<string, string>,
  sweptTables: ReadonlySet<string>,
): string[] {
  const violations: string[] = [];
  for (const file of dbTestFiles) {
    if (!file.content.includes(DB_TEST_IDENTIFIER_PREFIX)) {
      continue;
    }
    const reported = new Set<string>();
    for (const match of file.content.matchAll(TABLE_WRITE_PATTERN)) {
      const symbol = match[1];
      if (symbol === undefined || reported.has(symbol)) {
        continue;
      }
      const table = tableNamesBySchemaExport.get(symbol);
      if (
        table === undefined ||
        sweptTables.has(table) ||
        UNSWEPT_TABLE_REASONS.has(table)
      ) {
        continue;
      }
      reported.add(symbol);
      violations.push(
        `${file.path} writes "${table}" (schema export ${symbol}) and uses reserved-namespace identifiers, but ${DB_TEST_SWEEP_PATH} does not sweep that table, so an aborted run leaves its ${DB_TEST_IDENTIFIER_PREFIX} rows for the next run to collide with. Add the table to the sweep, or record it in UNSWEPT_TABLE_REASONS with the reason a sweep cannot cover it.`,
      );
    }
  }
  return violations;
}
