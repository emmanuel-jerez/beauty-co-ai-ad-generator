// Enforce the record that every `minimumReleaseAgeExclude` waiver must carry.
//
// A waiver is a deliberate, temporary hole in the 7-day release-age gate, and
// it rots in one direction only. pnpm fails loudly when a waiver is missing
// too early — a frozen-lockfile install re-verifies every entry and raises
// `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` naming the real publish timestamp —
// but says nothing at all when one is kept too long. Nothing else notices
// either, so entries sit past their removal date until someone happens to
// look. This is the thing that notices.
//
// Two halves, because they break for different reasons and different people
// can fix them:
//
//   shape   Every entry is covered by a `Remove after YYYY-MM-DD` comment and
//           recorded in the waiver ledger in docs/dependency-policy.md. Only a
//           commit can break this, so it is asserted against the real files by
//           the sibling test suite, which `pnpm agent:check` runs on every
//           build and push.
//   expiry  No entry's date has passed. Time breaks this, not a commit, which
//           is why the full check runs on the daily schedule instead of on
//           merge requests — a date rollover must not redden unrelated work,
//           and must never stand between a hotfix and production.
//
// `--shape-only` runs the first half alone. See docs/dependency-policy.md
// § Release-Age Waivers for the standing contract this enforces.

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const WORKSPACE_FILE = "pnpm-workspace.yaml";
const POLICY_FILE = "docs/dependency-policy.md";
const WAIVER_KEY = "minimumReleaseAgeExclude";
const LEDGER_HEADING = "## Release-Age Waivers";
const LEDGER_SUBHEADING = "### Waiver ledger";
const MILLISECONDS_PER_DAY = 86_400_000;

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export function parseIsoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  // Date.UTC rolls 2026-02-31 forward into March rather than rejecting it.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }
  return timestamp;
}

export function formatIsoDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

// The comment wraps across lines in practice, so callers join a block into one
// string before asking. Anything after the date is prose and ignored.
export function findRemovalDate(comment) {
  const match = /remove after\s+([^\s,;]+?)[.,;]?(?:\s|$)/i.exec(comment);
  if (!match) return { state: "missing" };
  const timestamp = parseIsoDate(match[1]);
  if (timestamp === undefined) {
    return { state: "unparseable", text: match[1] };
  }
  return { state: "found", timestamp };
}

function parseListItem(trimmed) {
  const match = /^-\s+(.+)$/.exec(trimmed);
  if (!match) return undefined;
  let rest = match[1].trim();
  let inlineComment;
  const hashIndex = rest.indexOf(" #");
  if (hashIndex !== -1) {
    inlineComment = rest.slice(hashIndex + 2).trim();
    rest = rest.slice(0, hashIndex).trim();
  }
  const spec = rest.replace(/^["']/, "").replace(/["']$/, "");
  if (spec === "") return undefined;
  return { spec, inlineComment };
}

// Hand-parsed rather than run through a YAML library on purpose: the removal
// dates live in the comments, and every YAML parser drops those.
//
// The cost of hand-parsing is that YAML has more than one way to write this
// list, and a form this function does not recognise would otherwise read as
// "no waivers" — silently permissive, which is the exact failure this checker
// exists to end. So anything inside the block that does not parse comes back
// as `unreadable` for the caller to fail on, rather than being skipped.
export function parseWaiverEntries(yamlText) {
  const lines = yamlText.split("\n");
  const keyIndex = lines.findIndex((line) => line.startsWith(`${WAIVER_KEY}:`));
  if (keyIndex === -1) return { found: false, entries: [], unreadable: [] };

  const entries = [];
  const unreadable = [];
  // `key: [a, b]` is a flow sequence: valid, equivalent, and not a block.
  const inline = lines[keyIndex].slice(`${WAIVER_KEY}:`.length).trim();
  if (inline !== "" && inline !== "[]") {
    return { found: true, entries, unreadable: [inline] };
  }

  let pending = [];
  let groupComment;
  for (let index = keyIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") continue;
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      pending.push(trimmed.slice(1).trim());
      continue;
    }
    // A sequence may sit at the key's own indentation, so column zero does not
    // end the block on its own — only a line that is not a list item does.
    const item = parseListItem(trimmed);
    if (item === undefined) {
      // Unindented, so this is the next top-level key and the block ended
      // cleanly. Indented, and it is something inside the block we cannot read.
      if (/^\s/.test(line)) unreadable.push(trimmed);
      break;
    }
    // A comment block covers every entry that follows it until the next one.
    if (pending.length > 0) {
      groupComment = pending.join(" ");
      pending = [];
    }
    entries.push({
      spec: item.spec,
      line: index + 1,
      comment: item.inlineComment ?? groupComment,
    });
  }
  return { found: true, entries, unreadable };
}

export function parseWaiverLedger(markdown) {
  const lines = markdown.split("\n");
  const headingIndex = lines.findIndex(
    (line) => line.trim() === LEDGER_HEADING,
  );
  if (headingIndex === -1) return { state: "no-section", specs: new Set() };

  let sectionEnd = lines.length;
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith("## ")) {
      sectionEnd = index;
      break;
    }
  }

  let ledgerIndex = -1;
  for (let index = headingIndex + 1; index < sectionEnd; index += 1) {
    if (lines[index].trim() === LEDGER_SUBHEADING) {
      ledgerIndex = index;
      break;
    }
  }
  if (ledgerIndex === -1) return { state: "no-ledger", specs: new Set() };

  let ledgerEnd = sectionEnd;
  for (let index = ledgerIndex + 1; index < sectionEnd; index += 1) {
    if (lines[index].startsWith("#")) {
      ledgerEnd = index;
      break;
    }
  }

  const specs = new Set();
  const body = lines.slice(ledgerIndex + 1, ledgerEnd).join("\n");
  for (const match of body.matchAll(/`([^`\n]+)`/g)) {
    specs.add(match[1]);
  }
  return { state: "found", specs };
}

export function checkDependencyWaivers({
  workspaceYaml,
  policyMarkdown,
  today,
  shapeOnly = false,
}) {
  const todayTimestamp = parseIsoDate(today);
  if (todayTimestamp === undefined) {
    throw new Error(`Expected today as YYYY-MM-DD, got "${today}".`);
  }

  const parsed = parseWaiverEntries(workspaceYaml);
  if (
    !parsed.found ||
    (parsed.entries.length === 0 && parsed.unreadable.length === 0)
  ) {
    return {
      problems: [],
      summary: [`No release-age waivers are in effect in ${WORKSPACE_FILE}.`],
    };
  }

  const problems = [];
  const summary = [];
  for (const text of parsed.unreadable) {
    problems.push(
      `${WORKSPACE_FILE} has ${WAIVER_KEY} content this check cannot read: "${text}". Write each waiver as an indented "- package@version" line so its removal date can be checked; an unreadable block must never be mistaken for an empty one.`,
    );
  }

  const ledger = parseWaiverLedger(policyMarkdown);
  // Only worth saying when there is a waiver that needed recording.
  if (parsed.entries.length > 0) {
    if (ledger.state === "no-section") {
      problems.push(
        `${POLICY_FILE} has no "${LEDGER_HEADING}" section, so no waiver can be recorded. Restore it before adding waivers.`,
      );
    } else if (ledger.state === "no-ledger") {
      problems.push(
        `${POLICY_FILE} has no "${LEDGER_SUBHEADING}" subsection under "${LEDGER_HEADING}". Restore it before adding waivers.`,
      );
    }
  }

  for (const entry of parsed.entries) {
    const where = `${WORKSPACE_FILE}:${entry.line} (${entry.spec})`;

    if (ledger.state === "found" && !ledger.specs.has(entry.spec)) {
      problems.push(
        `${where} is not recorded in the waiver ledger in ${POLICY_FILE}. Add an entry naming \`${entry.spec}\`, the reason, who approved it, and the removal condition — the YAML comment disappears with the waiver, so the ledger is the only durable record.`,
      );
    }

    const removal =
      entry.comment === undefined
        ? { state: "missing" }
        : findRemovalDate(entry.comment);

    if (removal.state === "missing") {
      problems.push(
        `${where} has no "Remove after YYYY-MM-DD" comment. Every waiver needs the date it stops being justified, either in a comment above its group or inline on its own line.`,
      );
      continue;
    }
    if (removal.state === "unparseable") {
      problems.push(
        `${where} says "Remove after ${removal.text}", which is not a YYYY-MM-DD date.`,
      );
      continue;
    }

    const daysLeft = Math.round(
      (removal.timestamp - todayTimestamp) / MILLISECONDS_PER_DAY,
    );
    if (!shapeOnly && daysLeft < 0) {
      problems.push(
        `${where} was due for removal after ${formatIsoDate(removal.timestamp)}, ${Math.abs(daysLeft)} day(s) ago. Drop the entry from ${WAIVER_KEY}; the matching \`overrides\` pin stays.`,
      );
      continue;
    }
    summary.push(
      `${entry.spec} -> remove after ${formatIsoDate(removal.timestamp)} (${daysLeft} day(s) left)`,
    );
  }

  return { problems, summary };
}

export function parseArguments(rawArguments) {
  const options = { shapeOnly: false, today: undefined };
  for (const argument of rawArguments) {
    if (argument === "--shape-only") {
      options.shapeOnly = true;
      continue;
    }
    if (argument.startsWith("--today=")) {
      options.today = argument.slice("--today=".length);
      continue;
    }
    throw new Error(
      `Unknown argument "${argument}". Usage: check-dependency-waiver-expiry.mjs [--shape-only] [--today=YYYY-MM-DD]`,
    );
  }
  return options;
}

// Everything the CLI does apart from touching `process`, so the exit code the
// scheduled job depends on is reachable from a test.
export function runCheck({
  argv,
  readFile = (file) => readFileSync(path.join(repoRoot, file), "utf8"),
  writeOut,
  writeError,
}) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    writeError(`dependency-waivers: ${error.message}\n`);
    return 1;
  }

  const { problems, summary } = checkDependencyWaivers({
    workspaceYaml: readFile(WORKSPACE_FILE),
    policyMarkdown: readFile(POLICY_FILE),
    today: options.today ?? formatIsoDate(Date.now()),
    shapeOnly: options.shapeOnly,
  });

  if (problems.length > 0) {
    for (const problem of problems) {
      writeError(`dependency-waivers: ${problem}\n`);
    }
    return 1;
  }
  for (const line of summary) {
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
