import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkMigrationSafety,
  checkRepositoryMigrationSafety,
  classifyMigration,
  parseAcknowledgmentLedger,
  runCheck,
  splitStatements,
} from "./check-migration-safety.mjs";

function classifications(sql) {
  return classifyMigration(sql).map((finding) => finding.classification);
}

function ledgerWith(items) {
  return ["## Acknowledgment ledger", "", ...items, ""].join("\n");
}

const EMPTY_LEDGER = ledgerWith([]);

describe("statement splitting", () => {
  it("splits on the drizzle breakpoint marker and drops empty chunks", () => {
    const sql = `CREATE TABLE "a" ("id" uuid);\n--> statement-breakpoint\nCREATE INDEX "idx_a" ON "a" ("id");--> statement-breakpoint\n`;
    assert.equal(splitStatements(sql).length, 2);
  });
});

describe("classification", () => {
  it("flags DROP TABLE as data-destructive", () => {
    assert.deepEqual(classifications(`DROP TABLE "memberships";`), [
      "data-destructive",
    ]);
  });

  it("flags DROP COLUMN as data-destructive", () => {
    assert.deepEqual(
      classifications(`ALTER TABLE "users" DROP COLUMN "display_name";`),
      ["data-destructive"],
    );
  });

  it("flags TRUNCATE as data-destructive", () => {
    assert.deepEqual(classifications(`TRUNCATE "audit_events";`), [
      "data-destructive",
    ]);
  });

  it("flags a column type change as data-destructive", () => {
    assert.deepEqual(
      classifications(
        `ALTER TABLE "assets" ALTER COLUMN "size_in_bytes" SET DATA TYPE integer;`,
      ),
      ["data-destructive"],
    );
  });

  it("flags a table rename as old-code-breaking", () => {
    assert.deepEqual(
      classifications(`ALTER TABLE "assets" RENAME TO "media_assets";`),
      ["old-code-breaking"],
    );
  });

  it("flags a column rename as old-code-breaking", () => {
    assert.deepEqual(
      classifications(
        `ALTER TABLE "assets" RENAME COLUMN "purpose" TO "kind";`,
      ),
      ["old-code-breaking"],
    );
  });

  it("flags a bare rename without the COLUMN keyword rather than passing it", () => {
    assert.deepEqual(
      classifications(`ALTER TABLE "assets" RENAME "purpose" TO "kind";`),
      ["old-code-breaking"],
    );
  });

  it("flags a NOT NULL column without a default on an existing table", () => {
    assert.deepEqual(
      classifications(`ALTER TABLE "users" ADD COLUMN "locale" text NOT NULL;`),
      ["apply-risk"],
    );
  });

  it("passes a NOT NULL column that carries a default", () => {
    assert.deepEqual(
      classifications(
        `ALTER TABLE "users" ADD COLUMN "locale" text DEFAULT 'en' NOT NULL;`,
      ),
      [],
    );
  });

  it("flags SET NOT NULL on an existing table", () => {
    assert.deepEqual(
      classifications(
        `ALTER TABLE "users" ALTER COLUMN "display_name" SET NOT NULL;`,
      ),
      ["apply-risk"],
    );
  });

  it("flags new CHECK, UNIQUE, and FOREIGN KEY constraints on an existing table", () => {
    const sql = [
      `ALTER TABLE "users" ADD CONSTRAINT "users_locale_check" CHECK ("locale" <> '');`,
      `ALTER TABLE "users" ADD CONSTRAINT "uq_users_locale" UNIQUE("locale");`,
      `ALTER TABLE "users" ADD CONSTRAINT "fk_users_team" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id");`,
    ].join("\n--> statement-breakpoint\n");
    assert.deepEqual(classifications(sql), [
      "apply-risk",
      "apply-risk",
      "apply-risk",
    ]);
  });

  it("flags a unique index added to an existing table", () => {
    assert.deepEqual(
      classifications(
        `CREATE UNIQUE INDEX "uq_idx_users_locale" ON "users" ("locale");`,
      ),
      ["apply-risk"],
    );
  });

  it("passes constraints and indexes on a table the same file creates", () => {
    const sql = [
      `CREATE TABLE "teams" ("id" uuid PRIMARY KEY, "name" text NOT NULL, CONSTRAINT "teams_name_check" CHECK (btrim("teams"."name") <> ''));`,
      `ALTER TABLE "teams" ADD CONSTRAINT "uq_teams_name" UNIQUE("name");`,
      `ALTER TABLE "teams" ADD CONSTRAINT "fk_teams_owner" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id");`,
      `CREATE UNIQUE INDEX "uq_idx_teams_name" ON "teams" ("name");`,
      `CREATE INDEX "idx_teams_owner" ON "teams" ("owner_id");`,
    ].join("\n--> statement-breakpoint\n");
    assert.deepEqual(classifications(sql), []);
  });

  it("reports every finding a single statement carries", () => {
    const findings = classifyMigration(
      `ALTER TABLE "users" DROP COLUMN "old", ALTER COLUMN "size" SET DATA TYPE integer;`,
    );
    assert.equal(findings.length, 2);
  });

  it("flags a destructive statement hiding after another in one chunk", () => {
    assert.deepEqual(
      classifications(
        `CREATE TABLE "replacement" ("id" uuid); DROP TABLE "original";`,
      ),
      ["data-destructive"],
    );
  });
});

describe("acknowledgment ledger parsing", () => {
  it("reads multi-line entries and strips the filename from the reason", () => {
    const ledger = parseAcknowledgmentLedger(
      ledgerWith([
        "- `0003_asset_domain.sql` — constraints sit on a column added",
        "  as nullable in the same file.",
      ]),
    );
    assert.deepEqual(ledger.entries, [
      {
        file: "0003_asset_domain.sql",
        reason:
          "constraints sit on a column added as nullable in the same file.",
      },
    ]);
    assert.deepEqual(ledger.unreadable, []);
  });

  it("reports list items without a migration filename as unreadable", () => {
    const ledger = parseAcknowledgmentLedger(
      ledgerWith(["- something without a backtick span"]),
    );
    assert.deepEqual(ledger.entries, []);
    assert.equal(ledger.unreadable.length, 1);
  });
});

describe("checkMigrationSafety", () => {
  const destructive = {
    name: "0004_drop_memberships.sql",
    sql: `DROP TABLE "memberships";`,
  };
  const additive = {
    name: "0005_add_notes.sql",
    sql: `CREATE TABLE "notes" ("id" uuid PRIMARY KEY);`,
  };

  it("fails a flagged migration with no acknowledgment", () => {
    const { problems } = checkMigrationSafety({
      migrations: [destructive],
      ledgerMarkdown: EMPTY_LEDGER,
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /0004_drop_memberships\.sql/);
    assert.match(problems[0], /data-destructive/);
  });

  it("passes a flagged migration that carries a reasoned acknowledgment", () => {
    const { problems, summary } = checkMigrationSafety({
      migrations: [destructive, additive],
      ledgerMarkdown: ledgerWith([
        "- `0004_drop_memberships.sql` — the membership feature was removed and its data deliberately expires with it.",
      ]),
    });
    assert.deepEqual(problems, []);
    assert.match(summary[0], /0004_drop_memberships\.sql/);
  });

  it("passes additive-only migrations silently", () => {
    const { problems, summary } = checkMigrationSafety({
      migrations: [additive],
      ledgerMarkdown: EMPTY_LEDGER,
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(summary, ["1 of 1 migration file(s) are additive-only."]);
  });

  it("fails an acknowledgment whose migration file no longer exists", () => {
    const { problems } = checkMigrationSafety({
      migrations: [additive],
      ledgerMarkdown: ledgerWith([
        "- `0009_gone.sql` — acknowledged long ago.",
      ]),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /does not exist/);
  });

  it("fails an acknowledgment for a migration the rules do not flag", () => {
    const { problems } = checkMigrationSafety({
      migrations: [additive],
      ledgerMarkdown: ledgerWith([
        "- `0005_add_notes.sql` — acknowledged just in case.",
      ]),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no longer flag/);
  });

  it("fails an acknowledgment without a reason", () => {
    const { problems } = checkMigrationSafety({
      migrations: [destructive],
      ledgerMarkdown: ledgerWith(["- `0004_drop_memberships.sql`"]),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /without a reason/);
  });

  it("fails duplicate acknowledgments for one file", () => {
    const { problems } = checkMigrationSafety({
      migrations: [destructive],
      ledgerMarkdown: ledgerWith([
        "- `0004_drop_memberships.sql` — reason one.",
        "- `0004_drop_memberships.sql` — reason two.",
      ]),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /more than once/);
  });

  it("fails when the ledger section is missing and something needs acknowledging", () => {
    const { problems } = checkMigrationSafety({
      migrations: [destructive],
      ledgerMarkdown: "# Migration Safety\n\nNo ledger here.\n",
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no "## Acknowledgment ledger" section/);
  });

  it("fails an empty migration listing instead of reading it as clean", () => {
    const { problems } = checkMigrationSafety({
      migrations: [],
      ledgerMarkdown: EMPTY_LEDGER,
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no migration files found/);
  });
});

describe("the committed repository history", () => {
  it("passes the check with the committed acknowledgments", () => {
    const { problems } = checkRepositoryMigrationSafety();
    assert.deepEqual(problems, []);
  });
});

describe("runCheck", () => {
  function run(overrides) {
    const out = [];
    const errors = [];
    const code = runCheck({
      argv: [],
      writeOut: (text) => out.push(text),
      writeError: (text) => errors.push(text),
      ...overrides,
    });
    return { code, out, errors };
  }

  it("exits zero and prints the summary when the history is clean", () => {
    const { code, out, errors } = run({
      check: () => ({ problems: [], summary: ["all additive"] }),
    });
    assert.equal(code, 0);
    assert.deepEqual(out, ["all additive\n"]);
    assert.deepEqual(errors, []);
  });

  it("exits non-zero and prints every problem to stderr", () => {
    const { code, errors } = run({
      check: () => ({ problems: ["bad one", "bad two"], summary: [] }),
    });
    assert.equal(code, 1);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /^migration-safety: bad one/);
  });

  it("rejects unknown arguments", () => {
    const { code, errors } = run({ argv: ["--force"] });
    assert.equal(code, 1);
    assert.match(errors[0], /unknown argument "--force"/);
  });

  it("fails loudly when the repository cannot be read", () => {
    const { code, errors } = run({
      check: () => {
        throw new Error("ENOENT: unreadable");
      },
    });
    assert.equal(code, 1);
    assert.match(errors[0], /ENOENT/);
  });
});
