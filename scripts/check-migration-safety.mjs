// Screen every committed migration for statements the manual
// `production-migration` button should not learn about at press time.
//
// The migration-validation job proves a migration is valid SQL against an
// empty container; nothing before this check asked whether it is *safe*
// against production data or against the still-serving old application in the
// migrate-then-promote window. This check classifies each statement in each
// file under app/lib/db/migrations/*.sql:
//
//   data-destructive    DROP TABLE, DROP COLUMN, TRUNCATE, column type
//                       changes (a rewrite that can narrow or lose data)
//   old-code-breaking   table or column renames — the old application keeps
//                       serving traffic between migrate and promote
//   apply-risk          statements that must validate existing rows to apply:
//                       NOT NULL without a default, SET NOT NULL, or a new
//                       CHECK / UNIQUE / FOREIGN KEY / PRIMARY KEY constraint
//                       or unique index on a table this file did not create
//
// Additive statements pass silently. A flagged file fails `pnpm build` unless
// docs/migration-safety.md carries a per-file acknowledgment naming the file
// and the reason it is safe or accepted. There is no global off-switch, and a
// stale acknowledgment — for a file that no longer exists, or one the rules no
// longer flag — fails too, so the ledger can only ever describe the present.
//
// Known false negatives, accepted deliberately (plan risk R-2 — the MR-02
// production-data rehearsal is the deeper net behind this screen):
//
//   - Keyword/statement-level analysis only. Destruction expressed as DML
//     (UPDATE nulling a column, INSERT-SELECT into a replacement table) or as
//     a `USING` expression on a type change is invisible until a later DROP.
//   - No cross-file schema model. A narrowing that spans migrations, or a
//     constraint whose safety depends on data shape, cannot be judged here.
//     The inverse bias is intentional: a constraint on a column added earlier
//     in the same file still flags, and the acknowledgment records why it is
//     safe instead of the code silently assuming it.
//   - Matching trusts Drizzle's mechanical output (one statement per
//     `--> statement-breakpoint` chunk, uppercase keywords, quoted
//     identifiers). Hand-written SQL could evade it — and hand-written
//     migrations are already forbidden by the schema-authority rules.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIRECTORY = "app/lib/db/migrations";
const LEDGER_FILE = "docs/migration-safety.md";
const LEDGER_HEADING = "## Acknowledgment ledger";
const MIGRATION_FILE_PATTERN = /^\d{4}_.+\.sql$/;

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export function splitStatements(sql) {
  return sql
    .split(/-->\s*statement-breakpoint/g)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk !== "");
}

function normalize(statement) {
  return statement.replace(/\s+/g, " ").trim();
}

function excerpt(statement) {
  const normalized = normalize(statement);
  return normalized.length > 96 ? `${normalized.slice(0, 93)}...` : normalized;
}

export function tablesCreatedIn(statements) {
  const tables = new Set();
  for (const statement of statements) {
    const pattern = /CREATE TABLE (?:IF NOT EXISTS )?(?:"[^"]+"\.)?"([^"]+)"/gi;
    for (const match of normalize(statement).matchAll(pattern)) {
      tables.add(match[1]);
    }
  }
  return tables;
}

function alterTableTarget(statement) {
  const match = /^ALTER TABLE (?:ONLY )?(?:"[^"]+"\.)?"([^"]+)"/i.exec(
    statement,
  );
  return match?.[1];
}

function uniqueIndexTarget(statement) {
  const match =
    /^CREATE UNIQUE INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?(?:"[^"]+" )?ON (?:"[^"]+"\.)?"([^"]+)"/i.exec(
      statement,
    );
  return match?.[1];
}

// One statement can carry several findings (a rename plus a type change);
// report each so the acknowledgment has the full picture to speak to.
export function classifyStatement(statement, createdTables) {
  const findings = [];
  const text = normalize(statement);
  const flag = (classification, detail) => {
    findings.push({ classification, detail, excerpt: excerpt(text) });
  };

  // Unanchored word matches on purpose: a destructive keyword hiding after
  // another statement in the same chunk must still flag. The cost is a
  // possible false positive on a string literal, which fails loudly and gets
  // an acknowledgment — the safe direction.
  if (/\bDROP TABLE\b/i.test(text)) {
    flag("data-destructive", "drops a table and every row in it");
  }
  if (/\bDROP COLUMN\b/i.test(text)) {
    flag("data-destructive", "drops a column and every value in it");
  }
  if (/\bTRUNCATE\b/i.test(text)) {
    flag("data-destructive", "truncates a table");
  }
  if (/\bALTER COLUMN\b[^;]*\b(?:SET DATA TYPE|TYPE)\b/i.test(text)) {
    flag(
      "data-destructive",
      "changes a column type — a rewrite that can narrow or lose data",
    );
  }
  if (/\bRENAME\b/i.test(text)) {
    if (/\bRENAME COLUMN\b/i.test(text)) {
      flag(
        "old-code-breaking",
        "renames a column the still-serving application reads by its old name",
      );
    } else {
      // RENAME TO renames the table; any other RENAME form (bare-column,
      // constraint) is flagged the same way rather than pattern-matched
      // exhaustively — unrecognized renames must not read as additive.
      flag(
        "old-code-breaking",
        "renames a table (or other object) the still-serving application references by its old name",
      );
    }
  }

  const alterTarget = alterTableTarget(text);
  if (alterTarget !== undefined && !createdTables.has(alterTarget)) {
    if (
      /\bADD COLUMN\b/i.test(text) &&
      /\bNOT NULL\b/i.test(text) &&
      !/\bDEFAULT\b/i.test(text)
    ) {
      flag(
        "apply-risk",
        `adds a NOT NULL column without a default to existing table "${alterTarget}" — fails to apply if the table has rows`,
      );
    }
    if (/\bSET NOT NULL\b/i.test(text)) {
      flag(
        "apply-risk",
        `sets NOT NULL on a column of existing table "${alterTarget}" — fails to apply if any row is NULL`,
      );
    }
    if (/\bADD CONSTRAINT\b/i.test(text) || /\bADD PRIMARY KEY\b/i.test(text)) {
      const kind = /\bFOREIGN KEY\b/i.test(text)
        ? "FOREIGN KEY"
        : /\bPRIMARY KEY\b/i.test(text)
          ? "PRIMARY KEY"
          : /\bUNIQUE\b/i.test(text)
            ? "UNIQUE"
            : /\bCHECK\b/i.test(text)
              ? "CHECK"
              : undefined;
      if (kind !== undefined) {
        flag(
          "apply-risk",
          `adds a ${kind} constraint to existing table "${alterTarget}" — it must validate every existing row to apply`,
        );
      }
    }
  }

  const indexTarget = uniqueIndexTarget(text);
  if (indexTarget !== undefined && !createdTables.has(indexTarget)) {
    flag(
      "apply-risk",
      `adds a unique index to existing table "${indexTarget}" — it must validate every existing row to apply`,
    );
  }

  return findings;
}

export function classifyMigration(sql) {
  const statements = splitStatements(sql);
  const createdTables = tablesCreatedIn(statements);
  const findings = [];
  statements.forEach((statement, index) => {
    for (const finding of classifyStatement(statement, createdTables)) {
      findings.push({ statementNumber: index + 1, ...finding });
    }
  });
  return findings;
}

// Mirrors the release-age waiver ledger parser: entries are markdown list
// items whose first backtick span names the migration file, followed by the
// reason. Anything list-shaped inside the section that does not parse comes
// back as unreadable for the caller to fail on — an unreadable ledger must
// never be mistaken for an empty one.
export function parseAcknowledgmentLedger(markdown) {
  const lines = markdown.split("\n");
  const headingIndex = lines.findIndex(
    (line) => line.trim() === LEDGER_HEADING,
  );
  if (headingIndex === -1) {
    return { state: "no-section", entries: [], unreadable: [] };
  }

  let sectionEnd = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith("## ")) {
      sectionEnd = index;
      break;
    }
  }

  const items = [];
  let current;
  for (let index = headingIndex + 1; index < sectionEnd; index += 1) {
    const line = lines[index];
    if (/^- /.test(line)) {
      current = { text: line.slice(2).trim() };
      items.push(current);
      continue;
    }
    if (current !== undefined && /^\s+\S/.test(line)) {
      current.text += ` ${line.trim()}`;
      continue;
    }
    current = undefined;
  }

  const entries = [];
  const unreadable = [];
  for (const item of items) {
    const spanMatch = /`([^`]+)`/.exec(item.text);
    if (spanMatch === null || !MIGRATION_FILE_PATTERN.test(spanMatch[1])) {
      unreadable.push(item.text);
      continue;
    }
    const reason = item.text
      .replace(spanMatch[0], "")
      .replace(/^[\s–—:,.-]+/, "")
      .trim();
    entries.push({ file: spanMatch[1], reason });
  }
  return { state: "found", entries, unreadable };
}

export function checkMigrationSafety({ migrations, ledgerMarkdown }) {
  const problems = [];
  const summary = [];

  if (migrations.length === 0) {
    problems.push(
      `no migration files found under ${MIGRATIONS_DIRECTORY}. This repository has committed migrations, so an empty listing means the check is reading the wrong place — that must never pass as a clean history.`,
    );
    return { problems, summary };
  }

  const ledger = parseAcknowledgmentLedger(ledgerMarkdown);
  for (const text of ledger.unreadable) {
    problems.push(
      `${LEDGER_FILE} has an acknowledgment entry this check cannot read: "${text}". Write each entry as a list item whose first backtick span is the migration filename, followed by the reason.`,
    );
  }

  const acknowledgments = new Map();
  for (const entry of ledger.entries) {
    if (acknowledgments.has(entry.file)) {
      problems.push(
        `${LEDGER_FILE} acknowledges \`${entry.file}\` more than once. Keep one entry per file so the recorded reason is unambiguous.`,
      );
      continue;
    }
    acknowledgments.set(entry.file, entry);
  }

  const migrationNames = new Set(migrations.map((migration) => migration.name));
  const flaggedFiles = new Set();

  for (const migration of [...migrations].sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const findings = classifyMigration(migration.sql);
    if (findings.length === 0) continue;
    flaggedFiles.add(migration.name);

    const acknowledgment = acknowledgments.get(migration.name);
    if (acknowledgment === undefined) {
      const detailLines = findings.map(
        (finding) =>
          `  statement ${finding.statementNumber} [${finding.classification}] ${finding.detail}: ${finding.excerpt}`,
      );
      const remedy =
        ledger.state === "no-section"
          ? `${LEDGER_FILE} has no "${LEDGER_HEADING}" section, so nothing can be acknowledged — restore it.`
          : `Acknowledge it in ${LEDGER_FILE} under "${LEDGER_HEADING}" with the reason it is safe or accepted, or regenerate the migration without the flagged statements.`;
      problems.push(
        `${MIGRATIONS_DIRECTORY}/${migration.name} has ${findings.length} flagged statement(s) and no committed acknowledgment.\n${detailLines.join("\n")}\n  ${remedy}`,
      );
      continue;
    }
    if (acknowledgment.reason === "") {
      problems.push(
        `${LEDGER_FILE} acknowledges \`${migration.name}\` without a reason. The reason is the record a reviewer and the button-presser rely on; name why the flagged statements are safe or accepted.`,
      );
      continue;
    }
    summary.push(
      `${migration.name} -> ${findings.length} flagged statement(s), acknowledged in ${LEDGER_FILE}`,
    );
  }

  for (const entry of ledger.entries) {
    if (!migrationNames.has(entry.file)) {
      problems.push(
        `${LEDGER_FILE} acknowledges \`${entry.file}\`, which does not exist under ${MIGRATIONS_DIRECTORY}. Remove the stale entry — an acknowledgment must never outlive what it acknowledged.`,
      );
      continue;
    }
    if (!flaggedFiles.has(entry.file)) {
      problems.push(
        `${LEDGER_FILE} acknowledges \`${entry.file}\`, which the rules no longer flag. Remove the entry — a standing acknowledgment for a clean file would silently cover whatever gets flagged there next.`,
      );
    }
  }

  const cleanCount = migrations.length - flaggedFiles.size;
  summary.push(
    `${cleanCount} of ${migrations.length} migration file(s) are additive-only.`,
  );
  return { problems, summary };
}

export function checkRepositoryMigrationSafety(rootDirectory = repoRoot) {
  const migrationsPath = path.join(rootDirectory, MIGRATIONS_DIRECTORY);
  const migrations = readdirSync(migrationsPath)
    .filter((name) => MIGRATION_FILE_PATTERN.test(name))
    .map((name) => ({
      name,
      sql: readFileSync(path.join(migrationsPath, name), "utf8"),
    }));
  const ledgerMarkdown = readFileSync(
    path.join(rootDirectory, LEDGER_FILE),
    "utf8",
  );
  return checkMigrationSafety({ migrations, ledgerMarkdown });
}

export function runCheck({
  argv,
  check = checkRepositoryMigrationSafety,
  writeOut,
  writeError,
}) {
  if (argv.length > 0) {
    writeError(
      `migration-safety: unknown argument "${argv[0]}". Usage: check-migration-safety.mjs\n`,
    );
    return 1;
  }

  let result;
  try {
    result = check();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeError(`migration-safety: ${message}\n`);
    return 1;
  }

  if (result.problems.length > 0) {
    for (const problem of result.problems) {
      writeError(`migration-safety: ${problem}\n`);
    }
    return 1;
  }
  for (const line of result.summary) {
    writeOut(`${line}\n`);
  }
  return 0;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  process.exitCode = runCheck({
    argv: process.argv.slice(2),
    writeOut: (text) => process.stdout.write(text),
    writeError: (text) => process.stderr.write(text),
  });
}
