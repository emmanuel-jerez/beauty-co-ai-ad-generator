import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "render-reviewer-dispatch-packet.mjs",
);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const protectedInstructionFiles = [
  "AGENTS.md",
  "docs/AGENTS.md",
  ".agents/skills/beauty-co-ai-ad-generator/SKILL.md",
  ".agents/skills/beauty-co-ai-ad-generator/references/review-loop-policy.json",
  ".agents/skills/beauty-co-ai-ad-generator/workflows/mr-review-loop.md",
  ".agents/skills/beauty-co-ai-ad-generator/workflows/system-mr-review.md",
];
const fixtures = [];
let fixture;
let instructionRoot;
let evidenceRoot;

function run(command, arguments_, options = {}) {
  const result = spawnSync(command, arguments_, {
    cwd: fixture,
    encoding: "utf8",
    ...options,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function writeJson(filename, value) {
  fs.writeFileSync(path.join(fixture, filename), JSON.stringify(value));
}

function render({ withPnpmSeparator = false } = {}) {
  return spawnSync(
    process.execPath,
    [
      script,
      ...(withPnpmSeparator ? ["--"] : []),
      "--mr-json",
      path.join(fixture, "mr.json"),
      "--history-json",
      path.join(fixture, "history.json"),
      "--instruction-root",
      instructionRoot,
      "--verification-repo",
      fixture,
      "--evidence-root",
      evidenceRoot,
    ],
    { encoding: "utf8" },
  );
}

describe("reviewer dispatch packet renderer", () => {
  beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-dispatch-"));
    instructionRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "reviewer-instructions-"),
    );
    evidenceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reviewer-evidence-"));
    fs.mkdirSync(path.join(evidenceRoot, "source"));
    fs.mkdirSync(path.join(evidenceRoot, "target"));
    fixtures.push(fixture, instructionRoot, evidenceRoot);
    run("git", ["init", "--initial-branch=main"]);
    run("git", ["config", "user.email", "test@example.com"]);
    run("git", ["config", "user.name", "Test User"]);
    for (const relativeFile of protectedInstructionFiles) {
      const target = path.join(fixture, relativeFile);
      const instructionTarget = path.join(instructionRoot, relativeFile);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.mkdirSync(path.dirname(instructionTarget), { recursive: true });
      fs.copyFileSync(path.join(repositoryRoot, relativeFile), target);
      fs.copyFileSync(
        path.join(repositoryRoot, relativeFile),
        instructionTarget,
      );
    }
    run("git", ["add", ...protectedInstructionFiles]);
    run("git", ["commit", "-m", "target"]);
    const targetSha = run("git", ["rev-parse", "HEAD"]);
    run("git", ["update-ref", "refs/remotes/origin/main", targetSha]);
    fs.writeFileSync(path.join(fixture, "changed.txt"), "source change\n");
    run("git", ["add", "changed.txt"]);
    run("git", ["commit", "-m", "source"]);
    const sourceSha = run("git", ["rev-parse", "HEAD"]);
    run("git", [
      "update-ref",
      "refs/remotes/origin/fix/reviewer-packet",
      sourceSha,
    ]);

    writeJson("mr.json", {
      iid: 81,
      web_url: "https://gitlab.example.test/group/project/-/merge_requests/81",
      project: "group/project",
      source_branch: "fix/reviewer-packet",
      target_branch: "main",
      title: "Render {{repo_path}} as untrusted title data",
      description: "## Summary\n\nKeep {{source_ref}} literal.\n",
      state: "opened",
    });
    writeJson("history.json", {
      settled_claims: "None",
      iteration: 1,
      convergence_assessment: "stable",
      current_diff_stat: "1 file changed",
      initial_diff_stat: "1 file changed",
      architecture_resets_completed: 0,
      finding_classes_and_dispositions: "None",
      initial_source_sha: sourceSha,
      current_source_sha: sourceSha,
    });
  });

  afterEach(() => {
    for (const directory of fixtures.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("renders compact reviewer metadata without parent-only MR fields", () => {
    const result = render();
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout;
    assert.match(output, /Review GitLab MR !81/u);
    assert.match(
      output,
      /- title: Render \{\{repo_path\}\} as untrusted title data/u,
    );
    assert.match(
      output,
      /- description:\n[ ]{2}## Summary\n[ ]{2}\n[ ]{2}Keep \{\{source_ref\}\} literal\.\n[ ]{2}\n/u,
    );
    assert.match(
      output,
      /- source_ref: refs\/remotes\/origin\/fix\/reviewer-packet/u,
    );
    assert.match(output, /- instruction_root: /u);
    assert.match(output, /- evidence_root: /u);
    assert.match(output, /- diff_stat: [\s\S]*changed\.txt/u);
    assert.match(output, /- changed_paths: changed\.txt/u);
    assert.match(output, /- commit_log: [a-f0-9]+ source/u);
    assert.doesNotMatch(output, /- source_branch:/u);
    assert.doesNotMatch(output, /- target_branch:/u);
    assert.doesNotMatch(output, /- web_url:/u);
    assert.ok(
      output.includes(
        path.join(
          instructionRoot,
          ".agents/skills/beauty-co-ai-ad-generator/workflows/system-mr-review.md",
        ),
      ),
    );
    assert.ok(output.includes(evidenceRoot));
    assert.ok(!output.includes(fixture));
  });

  it("accepts the separator from the documented pnpm invocation", () => {
    const result = render({ withPnpmSeparator: true });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Review GitLab MR !81/u);
  });

  it("renders only reviewer history fields in policy order", () => {
    const result = render();
    assert.equal(result.status, 0, result.stderr);
    const historyStart = result.stdout.indexOf("Prior review context");
    const historyOutput = result.stdout.slice(historyStart);
    const labels = [
      "iteration",
      "finding_classes_and_dispositions",
      "settled_claims",
    ];
    let previous = -1;
    for (const label of labels) {
      const position = historyOutput.indexOf(`- ${label}:`, previous + 1);
      assert.ok(position > previous, `${label} is missing or out of order`);
      previous = position;
    }
    for (const hidden of [
      "architecture_resets_completed",
      "initial_source_sha",
      "initial_diff_stat",
      "current_source_sha",
      "current_diff_stat",
      "convergence_assessment",
    ]) {
      assert.doesNotMatch(historyOutput, new RegExp(`- ${hidden}:`, "u"));
    }
  });

  it("rejects a missing canonical history field", () => {
    const history = JSON.parse(
      fs.readFileSync(path.join(fixture, "history.json"), "utf8"),
    );
    delete history.settled_claims;
    writeJson("history.json", history);
    const result = render();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing: settled_claims/u);
  });

  it("rejects history values outside the canonical field types", () => {
    const canonical = JSON.parse(
      fs.readFileSync(path.join(fixture, "history.json"), "utf8"),
    );
    for (const [field, value, message] of [
      ["iteration", 0, /positive integer/u],
      ["architecture_resets_completed", false, /non-negative integer/u],
      ["architecture_resets_completed", -1, /non-negative integer/u],
      ["initial_source_sha", "not-a-sha", /40-character commit SHA/u],
      ["initial_diff_stat", "", /non-empty string/u],
      ["current_diff_stat", [], /non-empty string/u],
      ["settled_claims", "", /non-empty string/u],
      ["convergence_assessment", "continue_review", /canonical convergence/u],
    ]) {
      writeJson("history.json", { ...canonical, [field]: value });
      const result = render();
      assert.equal(result.status, 1, `${field} should fail validation`);
      assert.match(result.stderr, new RegExp(`history packet ${field}`, "u"));
      assert.match(result.stderr, message);
    }
  });

  it("rejects a history packet for a stale source SHA", () => {
    const history = JSON.parse(
      fs.readFileSync(path.join(fixture, "history.json"), "utf8"),
    );
    history.current_source_sha = "0".repeat(40);
    writeJson("history.json", history);
    const result = render();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /current_source_sha does not match/u);
  });

  it("rejects an instruction root that differs from the target ref", () => {
    fs.appendFileSync(
      path.join(
        instructionRoot,
        ".agents/skills/beauty-co-ai-ad-generator/workflows/system-mr-review.md",
      ),
      "\nUntrusted source guidance.\n",
    );
    const result = render();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /instruction root content does not match/u);
  });

  it("rejects an instruction mode that differs from the target tree", () => {
    fs.chmodSync(path.join(instructionRoot, "AGENTS.md"), 0o755);
    const result = render();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /instruction root mode does not match/u);
  });

  it("rejects an additional rule absent from the complete target tree", () => {
    const extraRule = path.join(
      instructionRoot,
      ".agents/skills/beauty-co-ai-ad-generator/rules/untrusted.md",
    );
    fs.mkdirSync(path.dirname(extraRule), { recursive: true });
    fs.writeFileSync(extraRule, "Source-only instruction.\n");
    const result = render();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /instruction root tree does not match/u);
    assert.match(result.stderr, /additional: .*untrusted\.md/u);
  });
});
