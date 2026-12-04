import { describe, expect, it } from "vitest";

import * as schema from "../app/lib/db/schema";
import {
  DB_TEST_IDENTIFIER_PREFIX,
  DB_TEST_SWEEP_TARGETS,
  DB_TEST_SWEPT_TABLES,
} from "./db-test-sweep";
import {
  DB_TEST_VITEST_CONFIG,
  findDbConfigInvocationViolations,
  findDbScriptViolations,
  findEmptyInputViolations,
  findSweepCoverageViolations,
  findSweepSchemaViolations,
  indexSchemaTables,
  isScannedPath,
  type SchemaTable,
} from "./db-test-entry-point-checks";

const RUNNER = "tsx scripts/run-db-tests.ts";

describe("test:db script check", () => {
  it("accepts every db entry point that goes through the runner", () => {
    expect(
      findDbScriptViolations(
        new Map([
          ["test:db", RUNNER],
          ["test:db:identity", `${RUNNER} app/lib/db/schema.db.test.ts`],
        ]),
      ),
    ).toEqual([]);
  });

  it("reports a db entry point that calls vitest directly", () => {
    const violations = findDbScriptViolations(
      new Map([["test:db", `vitest run --config ${DB_TEST_VITEST_CONFIG}`]]),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("test:db");
    expect(violations[0]).toContain("scripts/run-db-tests.ts");
  });

  it("ignores scripts that are not db entry points", () => {
    expect(
      findDbScriptViolations(
        new Map([
          ["test", "vitest run"],
          ["test:render", "vitest run --config vitest.render.config.ts"],
        ]),
      ),
    ).toEqual([]);
  });
});

describe("db config invocation scan", () => {
  it("reports an executable surface that names the db config", () => {
    const violations = findDbConfigInvocationViolations([
      {
        path: ".husky/pre-push",
        content: `pnpm exec vitest run --config ${DB_TEST_VITEST_CONFIG}\n`,
      },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(".husky/pre-push:1");
  });

  it("reports a pipeline job that runs the db suite itself", () => {
    // A CI stage is an executable surface like any other: it would run the
    // suite without the migrate or the sweep, against whatever database the
    // job's DATABASE_URL happens to point at.
    const violations = findDbConfigInvocationViolations([
      {
        path: ".gitlab-ci.yml",
        content: `db-tests:\n  script:\n    - pnpm exec vitest run --config ${DB_TEST_VITEST_CONFIG}\n`,
      },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(".gitlab-ci.yml:3");
  });

  it("catches a spawn args array, not just a command line", () => {
    const violations = findDbConfigInvocationViolations([
      {
        path: "scripts/other-runner.ts",
        content: `spawn("vitest", ["run", "--config", "${DB_TEST_VITEST_CONFIG}"]);\n`,
      },
    ]);
    expect(violations).toHaveLength(1);
  });

  it("says nothing about a file that never names the config", () => {
    expect(
      findDbConfigInvocationViolations([
        { path: "scripts/thing.mjs", content: "console.log('hi');\n" },
      ]),
    ).toEqual([]);
  });

  it("exempts the runner, the sweep, the guard, and test fixtures", () => {
    for (const path of [
      "scripts/run-db-tests.ts",
      "scripts/db-test-sweep.ts",
      "scripts/check-db-test-entry-points.ts",
      "scripts/db-test-entry-point-checks.ts",
      "scripts/db-test-entry-point-checks.test.ts",
    ]) {
      expect(isScannedPath(path)).toBe(false);
    }
    expect(isScannedPath("scripts/some-other-script.ts")).toBe(true);
  });
});

describe("empty input guard", () => {
  it("fails loudly when an input resolved to nothing", () => {
    const violations = findEmptyInputViolations({
      scannedFiles: 12,
      dbTestFiles: 0,
      schemaTables: 3,
      sweepTargets: 6,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("dbTestFiles");
  });

  it("says nothing when every input found something", () => {
    expect(
      findEmptyInputViolations({
        scannedFiles: 12,
        dbTestFiles: 1,
        schemaTables: 3,
        sweepTargets: 6,
      }),
    ).toEqual([]);
  });
});

describe("schema table index", () => {
  it("maps the real schema's exports to their SQL names", () => {
    const { byTableName, tableNamesByExport } = indexSchemaTables(schema);

    expect(tableNamesByExport.get("users")).toBe("users");
    expect(byTableName.get("users")?.columns.has("clerk_user_id")).toBe(true);
  });

  it("skips exports that are not tables", () => {
    const { byTableName } = indexSchemaTables({
      notATable: "just a string",
      alsoNot: { shape: true },
    });
    expect(byTableName.size).toBe(0);
  });
});

describe("sweep target / schema agreement", () => {
  it("resolves every real sweep target against the real schema", () => {
    const { byTableName } = indexSchemaTables(schema);
    expect(
      findSweepSchemaViolations(DB_TEST_SWEEP_TARGETS, byTableName),
    ).toEqual([]);
  });

  it("reports a swept table the schema does not define", () => {
    const violations = findSweepSchemaViolations(
      [{ table: "renamed_away", column: "id" }],
      new Map<string, SchemaTable>(),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("renamed_away");
  });

  it("reports a swept column the schema does not define", () => {
    const schemaTables = new Map<string, SchemaTable>([
      ["users", { name: "users", columns: new Set(["id"]) }],
    ]);
    const violations = findSweepSchemaViolations(
      [{ table: "users", column: "clerk_user_id" }],
      schemaTables,
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("clerk_user_id");
  });
});

describe("reserved namespace", () => {
  it("stays the literal that db suites and the sweep SQL spell out", () => {
    // The coverage check finds suites by searching their text for this prefix,
    // so a suite writes it as a literal rather than importing it — importing
    // would make the file invisible to the very check that guards it. Renaming
    // the constant therefore has to be accompanied by a rename in each suite,
    // and this assertion is what makes that fail loudly.
    expect(DB_TEST_IDENTIFIER_PREFIX).toBe("db_test");
  });
});

describe("sweep coverage check", () => {
  const exports = new Map([
    ["users", "users"],
    ["auditEvents", "audit_events"],
  ]);

  it("accepts a suite whose written tables are all swept", () => {
    expect(
      findSweepCoverageViolations(
        [
          {
            path: "app/lib/db/schema.db.test.ts",
            content: `const id = "${DB_TEST_IDENTIFIER_PREFIX}_1";\nawait db.insert(users).values({});\n`,
          },
        ],
        exports,
        new Set(["users"]),
      ),
    ).toEqual([]);
  });

  it("reports a reserved-namespace write to an unswept table", () => {
    const violations = findSweepCoverageViolations(
      [
        {
          path: "app/lib/audit/audit.db.test.ts",
          content: `const id = "${DB_TEST_IDENTIFIER_PREFIX}_1";\nawait db.insert(auditEvents).values({});\n`,
        },
      ],
      exports,
      new Set(["users"]),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("audit_events");
  });

  it("sees through a namespaced schema import", () => {
    const violations = findSweepCoverageViolations(
      [
        {
          path: "app/lib/audit/audit.db.test.ts",
          content: `const id = "${DB_TEST_IDENTIFIER_PREFIX}_1";\nawait db.insert(schema.auditEvents).values({});\n`,
        },
      ],
      exports,
      new Set(["users"]),
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("audit_events");
  });

  it("ignores a suite that does not use the reserved namespace", () => {
    expect(
      findSweepCoverageViolations(
        [
          {
            path: "app/lib/audit/audit.db.test.ts",
            content: "await db.insert(auditEvents).values({});\n",
          },
        ],
        exports,
        new Set(["users"]),
      ),
    ).toEqual([]);
  });

  it("reports each unswept table once, however many writes it takes", () => {
    const violations = findSweepCoverageViolations(
      [
        {
          path: "app/lib/audit/audit.db.test.ts",
          content: `"${DB_TEST_IDENTIFIER_PREFIX}"\ndb.insert(auditEvents)\ndb.update(auditEvents)\ndb.delete(auditEvents)\n`,
        },
      ],
      exports,
      new Set(["users"]),
    );
    expect(violations).toHaveLength(1);
  });

  it("agrees with the sweep about the tables the real suites write", () => {
    // The real check runs over real files in `pnpm build`; this asserts the
    // two constants it compares are consistent with each other.
    for (const target of DB_TEST_SWEEP_TARGETS) {
      expect(DB_TEST_SWEPT_TABLES.has(target.table)).toBe(true);
    }
  });
});
