import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath, URL } from "node:url";
import {
  evaluateCommand,
  handlePreToolUse,
  invalidEventFinding,
} from "./pre-tool-use.mjs";
import {
  handleStop,
  needsAgentValidation,
  parseChangedPaths,
} from "./stop-validation.mjs";
import {
  handleStop as handleClaudeStop,
  needsAgentValidation as needsClaudeAgentValidation,
  parseChangedPaths as parseClaudeChangedPaths,
} from "../../.claude/hooks/stop-validation.mjs";

function onFeature() {
  return "chore/feature";
}

function onMain() {
  return "main";
}

function evaluate(command, resolveBranch = onFeature) {
  return evaluateCommand(command, { cwd: "/repo", resolveBranch });
}

const secretRunnerPath = fileURLToPath(
  new URL("../scripts/secret-runner.mjs", import.meta.url),
);
const safeSecretRunnerCommand = `node ${JSON.stringify(secretRunnerPath)} /tmp/wrapper.sh`;

describe("pre-tool-use git policy", () => {
  for (const command of [
    "git push origin main",
    "git push origin HEAD:main",
    "git push origin HEAD:refs/heads/main",
    "git push origin +main",
    "git push --force origin main",
    "echo hi && git push origin main",
    "git -C /somewhere/else push origin main",
    "(git push origin main)",
  ]) {
    it(`denies ${command}`, () => {
      const finding = evaluate(command);
      assert.equal(finding.allowed, false);
      assert.match(finding.reason, /never push to origin\/main/u);
    });
  }

  for (const command of [
    "git push -u origin HEAD",
    "git push origin feature/main-page",
    "git push origin main:other-branch",
    "git log --oneline origin/main..HEAD",
    "pnpm build",
  ]) {
    it(`allows ${command}`, () => {
      assert.equal(evaluate(command).allowed, true);
    });
  }

  it("denies git push --no-verify", () => {
    const finding = evaluate("git push --no-verify");
    assert.equal(finding.allowed, false);
    assert.match(finding.reason, /must not bypass hooks/u);
  });

  for (const command of ["git commit --no-verify -m x", "git commit -n -m x"]) {
    it(`denies hook bypass ${command}`, () => {
      const finding = evaluate(command);
      assert.equal(finding.allowed, false);
      assert.match(finding.reason, /must not bypass hooks/u);
    });
  }

  it("denies commit on a main checkout", () => {
    const finding = evaluate("git commit -m x", onMain);
    assert.equal(finding.allowed, false);
    assert.match(finding.reason, /never commit directly on main/u);
  });

  it("denies checkout main followed by commit", () => {
    const finding = evaluate("git checkout main && git commit -m x");
    assert.equal(finding.allowed, false);
  });

  it("allows checkout of a feature branch followed by commit", () => {
    assert.equal(
      evaluate("git checkout -b chore/next && git commit -m x").allowed,
      true,
    );
  });

  for (const command of [
    "git push",
    "git push origin HEAD",
    "git push -o ci.skip origin HEAD",
  ]) {
    it(`denies implicit current-branch push ${command} from main`, () => {
      const finding = evaluate(command, onMain);
      assert.equal(finding.allowed, false);
      assert.match(finding.reason, /never push while on main/u);
    });
  }

  it("allows pushing a named feature branch from a main checkout", () => {
    assert.equal(
      evaluate("git push origin chore/other-branch", onMain).allowed,
      true,
    );
  });
});

describe("pre-tool-use bws policy", () => {
  for (const command of [
    "bws run -- printenv",
    "bws run -- pnpm build 2>&1",
    "bws secret get META_TOKEN 2>/dev/null",
    "bws -o json secret list",
    "/usr/local/bin/bws run -- printenv",
    "bws \\\n  run -- printenv",
    "bws run -- ./script.sh > /tmp/log 2>&1",
    "bws secret get X > /dev/stdout",
    "bws secret get X > /tmp/log > /dev/stdout",
    "bws secret get X | grep -v TOKEN",
    "TOKEN=$(bws secret get X)",
    "cat <(bws secret get X)",
    'bash -c "bws run -- printenv"',
    "eval 'bws secret get X'",
    "b\\ws secret get X",
    'b"w"s secret get X',
    "cat > /tmp/wrapper.sh <<'EOF'\nbws run -- printenv\nEOF",
    "bws run -- ./script.sh > /tmp/log 2>&1 && cat /tmp/log",
  ]) {
    it(`denies direct invocation ${JSON.stringify(command)}`, () => {
      const finding = evaluate(command);
      assert.equal(finding.allowed, false);
      assert.match(finding.reason, /direct `bws run` and `bws secret` calls/u);
    });
  }

  it("allows the exact bounded secret runner command", () => {
    assert.equal(evaluate(safeSecretRunnerCommand).allowed, true);
  });

  for (const command of [
    `${safeSecretRunnerCommand}; cat /tmp/log`,
    `${safeSecretRunnerCommand} && grep ok /tmp/log`,
    `${safeSecretRunnerCommand} | tee /tmp/copy`,
    `${safeSecretRunnerCommand} > /dev/null`,
    `${safeSecretRunnerCommand}\ntrue`,
    `node '${secretRunnerPath}' /tmp/wrapper.sh`,
    `node ${JSON.stringify(secretRunnerPath)} "/tmp/wrapper.sh"`,
    `node ${JSON.stringify(secretRunnerPath)} tmp/wrapper.sh`,
    `node ${JSON.stringify(secretRunnerPath)} /tmp/../wrapper.sh`,
    `node ${JSON.stringify(secretRunnerPath)} /tmp/wrapper.sh extra`,
    "node .codex/scripts/secret-runner.mjs /tmp/wrapper.sh",
  ]) {
    it(`denies non-contract runner form ${JSON.stringify(command)}`, () => {
      const finding = evaluate(command);
      assert.equal(finding.allowed, false);
      assert.match(finding.reason, /secret runner must be the entire command/u);
    });
  }

  for (const command of [
    "bws --version",
    "bws --help",
    "echo bws-notes.txt",
    "project-devctl gitlab-mr read --repo=x/y --iid=1",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => {
      assert.equal(evaluate(command).allowed, true);
    });
  }
});

describe("pre-tool-use event validation", () => {
  it("denies malformed events", () => {
    assert.equal(invalidEventFinding().allowed, false);
    assert.equal(handlePreToolUse({}).allowed, false);
    assert.equal(
      handlePreToolUse({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: "/repo",
        tool_input: {},
      }).allowed,
      false,
    );
  });

  it("evaluates well-formed events", () => {
    const finding = handlePreToolUse(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: "/repo",
        tool_input: { command: "git push origin main" },
      },
      { resolveBranch: onFeature },
    );
    assert.equal(finding.allowed, false);
  });

  for (const command of ["git commit -m x", "git push origin HEAD"]) {
    it(`uses the tool workdir for ${command}`, () => {
      const finding = handlePreToolUse(
        {
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          cwd: "/repo",
          tool_input: {
            command,
            workdir: "../repo-fix-worktree",
          },
        },
        {
          resolveBranch(cwd) {
            return cwd === "/repo-fix-worktree" ? "fix/worktree" : "main";
          },
        },
      );
      assert.equal(finding.allowed, true);
    });
  }

  it("uses a main tool workdir instead of the feature session cwd", () => {
    const finding = handlePreToolUse(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: "/repo-fix-worktree",
        tool_input: {
          command: "git commit -m x",
          workdir: "/repo",
        },
      },
      {
        resolveBranch(cwd) {
          return cwd === "/repo" ? "main" : "fix/worktree";
        },
      },
    );
    assert.equal(finding.allowed, false);
    assert.match(finding.reason, /never commit directly on main/u);
  });

  it("denies a non-string tool workdir", () => {
    assert.equal(
      handlePreToolUse({
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        cwd: "/repo",
        tool_input: { command: "git commit -m x", workdir: 42 },
      }).allowed,
      false,
    );
  });
});

describe("stop-validation path triggers", () => {
  for (const filename of [
    "AGENTS.md",
    "CLAUDE.md",
    "docs/AGENTS.md",
    ".codex/config.toml",
    ".codex/hooks.json",
    ".codex/hooks/pre-tool-use.mjs",
    ".codex/scripts/secret-runner.mjs",
    ".codex/agents/system-mr-reviewer.toml",
    "docs/codex-specialist-agents.md",
    "docs/plans/phase-1-foundation.md",
    "scripts/agent-guidance/check.mjs",
    "scripts/agent-guidance/check.test.mjs",
    "scripts/agent-guidance/stop-validation.mjs",
    "scripts/agent-guidance/future-enforcement.mjs",
    ".agents/skills/beauty-co-ai-ad-generator/SKILL.md",
    ".claude/settings.json",
    ".claude/hooks/stop-validation.mjs",
    ".claude/skills/beauty-co-ai-ad-generator/SKILL.md",
    ".claude/agents/system-mr-reviewer.md",
  ]) {
    it(`requires Codex and Claude validation for ${filename}`, () => {
      assert.equal(needsAgentValidation([filename]), true);
      assert.equal(needsClaudeAgentValidation([filename]), true);
    });
  }

  for (const filename of ["README.md", "docs/secrets.md", "app/routes.ts"]) {
    it(`does not require Codex or Claude validation for ${filename}`, () => {
      assert.equal(needsAgentValidation([filename]), false);
      assert.equal(needsClaudeAgentValidation([filename]), false);
    });
  }
});

describe("stop-validation status parsing", () => {
  it("reads paths out of porcelain -z output including renames", () => {
    const output =
      "M  AGENTS.md\0R  docs/new.md\0docs/old.md\0?? scratch.txt\0";
    assert.deepEqual(parseChangedPaths(output), [
      "AGENTS.md",
      "docs/new.md",
      "docs/old.md",
      "scratch.txt",
    ]);
    assert.deepEqual(parseClaudeChangedPaths(output), [
      "AGENTS.md",
      "docs/new.md",
      "docs/old.md",
      "scratch.txt",
    ]);
  });
});

describe("stop-validation handleStop", () => {
  const stopEvent = {
    hook_event_name: "Stop",
    cwd: "/repo",
    stop_hook_active: false,
  };
  const dependencies = {
    findRepoRoot: () => "/repo",
  };

  it("blocks malformed events", () => {
    assert.equal(handleStop({}).continue, false);
    assert.equal(handleClaudeStop({}).continue, false);
  });

  it("passes through when the stop hook is already active", () => {
    assert.equal(
      handleStop({ ...stopEvent, stop_hook_active: true }).continue,
      true,
    );
    assert.equal(
      handleClaudeStop({ ...stopEvent, stop_hook_active: true }).continue,
      true,
    );
  });

  it("continues when no guidance path changed", () => {
    const result = handleStop(stopEvent, {
      ...dependencies,
      changedPaths: () => ["app/routes.ts"],
    });
    assert.equal(result.continue, true);
    assert.equal(
      handleClaudeStop(stopEvent, {
        ...dependencies,
        changedPaths: () => ["app/routes.ts"],
      }).continue,
      true,
    );
  });

  it("continues when guidance changed and agent:check passes", () => {
    const result = handleStop(stopEvent, {
      ...dependencies,
      changedPaths: () => ["AGENTS.md"],
      runAgentCheck: () => ({ passed: true, summary: "" }),
    });
    assert.equal(result.continue, true);
    assert.equal(
      handleClaudeStop(stopEvent, {
        ...dependencies,
        changedPaths: () => ["CLAUDE.md"],
        runAgentCheck: () => ({ passed: true, summary: "" }),
      }).continue,
      true,
    );
  });

  it("blocks when guidance changed and agent:check fails", () => {
    const result = handleStop(stopEvent, {
      ...dependencies,
      changedPaths: () => ["AGENTS.md"],
      runAgentCheck: () => ({ passed: false, summary: "agent-guidance: bad" }),
    });
    assert.equal(result.continue, false);
    assert.match(result.reason, /agent-guidance: bad/u);
    const claudeResult = handleClaudeStop(stopEvent, {
      ...dependencies,
      changedPaths: () => [".claude/settings.json"],
      runAgentCheck: () => ({
        passed: false,
        summary: "agent-guidance: bad",
      }),
    });
    assert.equal(claudeResult.continue, false);
    assert.match(claudeResult.reason, /agent-guidance: bad/u);
  });
});
