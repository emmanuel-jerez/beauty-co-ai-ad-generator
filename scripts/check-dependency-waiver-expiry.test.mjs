import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkDependencyWaivers,
  findRemovalDate,
  parseArguments,
  parseIsoDate,
  parseWaiverEntries,
  parseWaiverLedger,
  runCheck,
} from "./check-dependency-waiver-expiry.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const LEDGER = `## Release-Age Waivers

### Waiver ledger

- \`brace-expansion@5.0.9\` — approved 2026-07-24.
- \`@esbuild/*\` — approved 2026-07-24.
- \`nanoid@3.3.18\` — approved 2026-08-13.

### Retired waivers

- \`fast-uri@3.1.5\` — retired 2026-08-13.

## Audit Exceptions

- \`stray@1.0.0\` is named outside the ledger and must not count.
`;

function check(yaml, options = {}) {
  return checkDependencyWaivers({
    workspaceYaml: yaml,
    policyMarkdown: options.policyMarkdown ?? LEDGER,
    today: options.today ?? "2026-08-13",
    shapeOnly: options.shapeOnly ?? false,
  });
}

test("parseIsoDate accepts real dates and rejects impossible ones", () => {
  assert.equal(parseIsoDate("2026-08-14"), Date.UTC(2026, 7, 14));
  // Date.UTC would roll these forward into the next month instead of failing.
  for (const value of ["2026-02-31", "2026-13-01", "2026-8-14", "", "soon"]) {
    assert.equal(parseIsoDate(value), undefined, `${value} should be rejected`);
  }
});

test("findRemovalDate reads the date out of surrounding prose", () => {
  assert.deepEqual(findRemovalDate("Remove after 2026-08-14 when it clears."), {
    state: "found",
    timestamp: Date.UTC(2026, 7, 14),
  });
  assert.deepEqual(findRemovalDate("remove after 2026-08-14."), {
    state: "found",
    timestamp: Date.UTC(2026, 7, 14),
  });
  assert.deepEqual(findRemovalDate("Approved by Emi; no date here."), {
    state: "missing",
  });
  assert.deepEqual(findRemovalDate("Remove after the next release."), {
    state: "unparseable",
    text: "the",
  });
});

test("one comment covers every entry that follows it", () => {
  const { entries } = parseWaiverEntries(`minimumReleaseAgeExclude:
  # Remove after 2026-08-06.
  - brace-expansion@5.0.9
  - "@esbuild/*"
  # Remove after 2026-08-14.
  - nanoid@3.3.18
`);
  assert.deepEqual(
    entries.map((entry) => entry.spec),
    ["brace-expansion@5.0.9", "@esbuild/*", "nanoid@3.3.18"],
  );
  assert.equal(entries[0].comment, "Remove after 2026-08-06.");
  // The second entry inherits the group comment rather than losing it.
  assert.equal(entries[1].comment, "Remove after 2026-08-06.");
  assert.equal(entries[2].comment, "Remove after 2026-08-14.");
});

test("a comment wrapped across lines still yields its date", () => {
  const { entries } = parseWaiverEntries(`minimumReleaseAgeExclude:
  # Approved security patch for GHSA-2v37-7h3g-55p8; exact pin. Remove after
  # 2026-08-14 when it clears the 7-day window.
  - nanoid@3.3.18
`);
  assert.deepEqual(findRemovalDate(entries[0].comment), {
    state: "found",
    timestamp: Date.UTC(2026, 7, 14),
  });
});

test("an inline comment covers only its own entry", () => {
  const { entries } = parseWaiverEntries(`minimumReleaseAgeExclude:
  # Remove after 2026-08-06.
  - brace-expansion@5.0.9
  - nanoid@3.3.18 # Remove after 2026-08-14.
`);
  assert.equal(entries[1].comment, "Remove after 2026-08-14.");
});

test("the block ends at the next top-level key", () => {
  const { entries } = parseWaiverEntries(`minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - nanoid@3.3.18

blockExoticSubdeps: true
  - not-an-entry
`);
  assert.deepEqual(
    entries.map((entry) => entry.spec),
    ["nanoid@3.3.18"],
  );
});

test("parseWaiverLedger reads only the ledger subsection", () => {
  const ledger = parseWaiverLedger(LEDGER);
  assert.equal(ledger.state, "found");
  assert.equal(ledger.specs.has("nanoid@3.3.18"), true);
  assert.equal(ledger.specs.has("@esbuild/*"), true);
  // Named in a later section, so it is not a ledger entry.
  assert.equal(ledger.specs.has("stray@1.0.0"), false);
  // Retired entries are kept as precedent, not as standing approval.
  assert.equal(ledger.specs.has("fast-uri@3.1.5"), false);
});

test("a waiver recorded only under retired entries is not approved", () => {
  // Otherwise re-adding a glob like `@esbuild/*` years later would satisfy the
  // ledger requirement off an approval nobody gave for the new occasion.
  const { problems } = check(`minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - fast-uri@3.1.5
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not recorded in the waiver ledger/);
});

test("a waiver still inside its window passes", () => {
  const { problems, summary } = check(`minimumReleaseAgeExclude:
  # Remove after 2026-08-14 when it clears the 7-day window.
  - nanoid@3.3.18
`);
  assert.deepEqual(problems, []);
  assert.deepEqual(summary, [
    "nanoid@3.3.18 -> remove after 2026-08-14 (1 day(s) left)",
  ]);
});

test("the removal date itself is still inside the window", () => {
  const yaml = `minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - nanoid@3.3.18
`;
  // "Remove after 2026-08-14" means the 14th is the last legitimate day.
  assert.deepEqual(check(yaml, { today: "2026-08-14" }).problems, []);
  const dayAfter = check(yaml, { today: "2026-08-15" });
  assert.equal(dayAfter.problems.length, 1);
  assert.match(dayAfter.problems[0], /was due for removal after 2026-08-14/);
});

test("an expired waiver fails and names how late it is", () => {
  const { problems } = check(
    `minimumReleaseAgeExclude:
  # Remove after 2026-08-06.
  - brace-expansion@5.0.9
`,
    { today: "2026-08-13" },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /brace-expansion@5\.0\.9/);
  assert.match(problems[0], /7 day\(s\) ago/);
});

test("an entry with no dated comment fails", () => {
  const { problems } = check(`minimumReleaseAgeExclude:
  # Approved by Emi for the nanoid advisory.
  - nanoid@3.3.18
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no "Remove after YYYY-MM-DD" comment/);
});

test("an entry whose comment was lost entirely fails", () => {
  const { problems } = check(`minimumReleaseAgeExclude:
  - nanoid@3.3.18
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no "Remove after YYYY-MM-DD" comment/);
});

test("an unparseable removal date fails as its own case", () => {
  const { problems } = check(`minimumReleaseAgeExclude:
  # Remove after 2026-02-31.
  - nanoid@3.3.18
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not a YYYY-MM-DD date/);
});

test("a waiver missing from the ledger fails", () => {
  const { problems } = check(`minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - undici@7.29.0
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not recorded in the waiver ledger/);
});

test("a missing ledger section is reported once, not per entry", () => {
  const { problems } = check(
    `minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - nanoid@3.3.18
  - undici@7.29.0
`,
    { policyMarkdown: "# Dependency Management Policy\n" },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /has no "## Release-Age Waivers" section/);
});

test("shape-only keeps the format failures and drops the expiry one", () => {
  const expired = `minimumReleaseAgeExclude:
  # Remove after 2026-08-06.
  - brace-expansion@5.0.9
`;
  assert.deepEqual(check(expired, { shapeOnly: true }).problems, []);

  const undated = `minimumReleaseAgeExclude:
  - nanoid@3.3.18
`;
  assert.equal(check(undated, { shapeOnly: true }).problems.length, 1);
});

test("a sequence at the key's own indentation is still read", () => {
  // Valid YAML, identical in meaning to the indented form, and previously
  // parsed as zero entries — an expired waiver written this way passed.
  const { entries, unreadable } = parseWaiverEntries(`minimumReleaseAgeExclude:
# Remove after 2026-08-06.
- brace-expansion@5.0.9

blockExoticSubdeps: true
`);
  assert.deepEqual(unreadable, []);
  assert.deepEqual(
    entries.map((entry) => entry.spec),
    ["brace-expansion@5.0.9"],
  );
  assert.equal(entries[0].comment, "Remove after 2026-08-06.");
});

test("a flow sequence fails rather than reading as no waivers", () => {
  const { problems } = check(
    `minimumReleaseAgeExclude: [brace-expansion@5.0.9]
blockExoticSubdeps: true
`,
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /cannot read: "\[brace-expansion@5\.0\.9\]"/);
});

test("unreadable content inside the block fails rather than being skipped", () => {
  const { problems } = check(`minimumReleaseAgeExclude:
  brace-expansion: "5.0.9"
`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /cannot read/);
});

test("no waivers at all is a pass, not a missing-key failure", () => {
  for (const yaml of [
    "packages: []\n",
    "minimumReleaseAgeExclude:\n",
    "minimumReleaseAgeExclude: []\n",
  ]) {
    const { problems, summary } = check(yaml);
    assert.deepEqual(problems, []);
    assert.deepEqual(summary, [
      "No release-age waivers are in effect in pnpm-workspace.yaml.",
    ]);
  }
});

test("parseArguments accepts the documented flags and rejects the rest", () => {
  assert.deepEqual(parseArguments([]), { shapeOnly: false, today: undefined });
  assert.deepEqual(parseArguments(["--shape-only", "--today=2026-08-14"]), {
    shapeOnly: true,
    today: "2026-08-14",
  });
  assert.throws(() => parseArguments(["--tomorrow"]), /Unknown argument/);
});

test("checkDependencyWaivers refuses a today it cannot parse", () => {
  assert.throws(
    () => check("minimumReleaseAgeExclude:\n  - x\n", { today: "yesterday" }),
    /Expected today as YYYY-MM-DD/,
  );
});

// The scheduled job is a red-or-green signal and nothing else, so the exit
// code is the whole contract with CI. These drive it the way the job does.
function run(argv, files) {
  const out = [];
  const errors = [];
  const code = runCheck({
    argv,
    readFile: (file) => files[file],
    writeOut: (text) => out.push(text),
    writeError: (text) => errors.push(text),
  });
  return { code, out: out.join(""), errors: errors.join("") };
}

test("an expired waiver exits non-zero and explains itself on stderr", () => {
  const { code, out, errors } = run(["--today=2026-08-15"], {
    "pnpm-workspace.yaml": `minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - nanoid@3.3.18
`,
    "docs/dependency-policy.md": LEDGER,
  });
  assert.equal(code, 1);
  assert.equal(out, "");
  assert.match(errors, /^dependency-waivers: /);
  assert.match(errors, /was due for removal after 2026-08-14/);
});

test("a healthy waiver exits zero and reports on stdout", () => {
  const { code, out, errors } = run(["--today=2026-08-13"], {
    "pnpm-workspace.yaml": `minimumReleaseAgeExclude:
  # Remove after 2026-08-14.
  - nanoid@3.3.18
`,
    "docs/dependency-policy.md": LEDGER,
  });
  assert.equal(code, 0);
  assert.equal(errors, "");
  assert.match(out, /nanoid@3\.3\.18 -> remove after 2026-08-14/);
});

test("a bad argument exits non-zero without a stack trace", () => {
  const { code, errors } = run(["--tomorrow"], {});
  assert.equal(code, 1);
  assert.match(errors, /^dependency-waivers: Unknown argument "--tomorrow"/);
});

// The real files, in shape-only mode. This runs inside `pnpm agent:check`, so
// it must never depend on the date: a waiver going stale overnight is the
// scheduled job's business, and must not be able to block a build or a deploy.
test("the repository's own waivers satisfy the shape contract", () => {
  const { problems } = checkDependencyWaivers({
    workspaceYaml: readFileSync(
      path.join(repoRoot, "pnpm-workspace.yaml"),
      "utf8",
    ),
    policyMarkdown: readFileSync(
      path.join(repoRoot, "docs/dependency-policy.md"),
      "utf8",
    ),
    today: "2000-01-01",
    shapeOnly: true,
  });
  assert.deepEqual(problems, []);
});
