import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  GARDENER_COMMANDS,
  GARDENER_ENVIRONMENT_KEYS,
  collectGardenerReport,
  gardenerChildEnvironment,
  parseArguments,
  runGardenerCommand,
  writeNewReport,
} from "./documentation-gardener.mjs";

const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gardener-"));
  fixtures.push(root);
  fs.mkdirSync(path.join(root, "docs", "plans"), { recursive: true });
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# Agents\n");
  fs.writeFileSync(path.join(root, "README.md"), "# Project\n");
  return root;
}

describe("documentation gardener", () => {
  it("uses a fixed non-secret, non-production command surface", () => {
    assert.deepEqual(GARDENER_COMMANDS, {
      agentCheck: { command: "pnpm", args: ["agent:check"] },
      planLastChanged: {
        command: "git",
        args: ["log", "-1", "--format=%cI", "--"],
      },
    });
    assert.throws(
      () => runGardenerCommand("deploy"),
      /Unsupported gardener command/u,
    );
    assert.deepEqual(parseArguments(["--", "--stale-days=14"]), {
      output: null,
      staleDays: 14,
    });
  });

  it("forwards only explicit non-secret runtime environment values", () => {
    const root = fixture();
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    const fakePnpm = path.join(bin, "pnpm");
    fs.writeFileSync(
      fakePnpm,
      "#!/bin/sh\n/usr/bin/env > child-environment.txt\n",
    );
    fs.chmodSync(fakePnpm, 0o755);
    const environment = {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: "/safe/home",
      CI: "true",
      BWS_ACCESS_TOKEN: "bws-secret-sentinel",
      DATABASE_URL: "database-secret-sentinel",
      GITLAB_TOKEN: "gitlab-secret-sentinel",
    };
    const childEnvironment = gardenerChildEnvironment(environment);

    assert.deepEqual(childEnvironment, {
      CI: "true",
      HOME: "/safe/home",
      PATH: environment.PATH,
    });
    assert.deepEqual(
      Object.keys(childEnvironment).filter((key) =>
        GARDENER_ENVIRONMENT_KEYS.includes(key),
      ),
      Object.keys(childEnvironment),
    );
    assert.equal(JSON.stringify(childEnvironment).includes("sentinel"), false);

    assert.deepEqual(
      runGardenerCommand("agentCheck", {
        repoRoot: root,
        environment,
      }),
      { status: "pass", exitCode: 0 },
    );
    const observedEnvironment = fs.readFileSync(
      path.join(root, "child-environment.txt"),
      "utf8",
    );
    assert.match(observedEnvironment, /CI=true/u);
    assert.equal(observedEnvironment.includes("sentinel"), false);
  });

  it("reports broken links, exact duplicates, and stale plans", () => {
    const root = fixture();
    const repeated =
      "This deliberately long guidance paragraph is repeated exactly so the gardener can identify duplicated policy without fuzzy matching or speculative interpretation. It stays longer than the minimum threshold.";
    fs.writeFileSync(
      path.join(root, "docs", "one.md"),
      `# One\n\n[Missing](missing.md)\n[Invalid](two.md#bad%anchor)\n\n${repeated}\n`,
    );
    fs.writeFileSync(
      path.join(root, "docs", "two.md"),
      `# Two\n\n${repeated}\n`,
    );
    fs.writeFileSync(
      path.join(root, "docs", "plans", "active.md"),
      "# Active\n\n```yaml\nplan:\n  status: active # proposed | active | blocked | complete\nprogress:\n  MR-01: complete # pending | active | blocked | complete\n```\n",
    );

    const result = collectGardenerReport(root, {
      agentCheck: { status: "pass", exitCode: 0 },
      lastChangedAt: () => new Date("2026-01-01T00:00:00.000Z"),
      now: new Date("2026-07-27T00:00:00.000Z"),
      staleDays: 30,
    });

    assert.match(result.report, /docs\/one\.md -> missing\.md/u);
    assert.match(
      result.report,
      /docs\/one\.md has invalid link two\.md#bad%anchor/u,
    );
    assert.match(result.report, /docs\/one\.md, docs\/two\.md/u);
    assert.match(result.report, /records complete progress but status active/u);
    assert.match(result.report, /is active and 207 days old/u);
    assert.equal(result.findingCount, 5);
  });

  it("creates reports only in the repository or OS temp and never overwrites", () => {
    const root = fixture();
    const target = path.join(root, "report.md");
    assert.equal(writeNewReport(root, target, "# Report\n"), target);
    assert.throws(
      () => writeNewReport(root, target, "# Replacement\n"),
      /EEXIST/u,
    );
    assert.throws(
      () =>
        writeNewReport(
          root,
          path.join(path.parse(root).root, "outside-report.md"),
          "# Report\n",
        ),
      /must stay inside/u,
    );
  });
});
