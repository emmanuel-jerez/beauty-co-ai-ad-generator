import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath, URL } from "node:url";

const hookPath = fileURLToPath(new URL("./bws-guard.mjs", import.meta.url));
const safeRunnerCommand =
  'node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" /tmp/wrapper.sh';

function runGuard(payload) {
  const result = spawnSync("node", [hookPath], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

function bashPayload(command) {
  return { tool_name: "Bash", tool_input: { command } };
}

describe("bws-guard bounded secret runner", () => {
  it("allows the exact standalone runner command", () => {
    assert.equal(runGuard(bashPayload(safeRunnerCommand)).status, 0);
  });

  for (const command of [
    `${safeRunnerCommand}; cat /tmp/log`,
    `${safeRunnerCommand} && grep ok /tmp/log`,
    `${safeRunnerCommand} | tee /tmp/copy`,
    `${safeRunnerCommand} > /dev/null`,
    `${safeRunnerCommand}\ntrue`,
    `node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" "/tmp/wrapper.sh"`,
    'node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" tmp/wrapper.sh',
    'node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" /tmp/../wrapper.sh',
    'node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" /tmp/wrapper.sh extra',
    "node .claude/scripts/secret-runner.mjs /tmp/wrapper.sh",
  ]) {
    it(`blocks non-contract runner form ${JSON.stringify(command)}`, () => {
      const { status, stderr } = runGuard(bashPayload(command));
      assert.equal(status, 2);
      assert.match(stderr, /secret runner must be the entire command/u);
    });
  }
});

describe("bws-guard direct invocation refusal", () => {
  for (const command of [
    "bws run -- printenv",
    "bws run -- ./script.sh > /tmp/log 2>&1",
    "bws secret get X > /dev/stdout",
    "bws secret get X > /tmp/log > /dev/stdout",
    "bws secret get X | grep -v TOKEN",
    "TOKEN=$(bws secret get X)",
    "cat <(bws secret get X)",
    'bash -c "bws run -- printenv"',
    "eval 'bws secret get X'",
    "/usr/local/bin/bws run -- printenv",
    "b\\ws secret get X",
    'b"w"s secret get X',
    "bws \\\n      run -- printenv",
    "cat > /tmp/wrapper.sh <<'EOF'\nbws run -- printenv\nEOF",
    "bash <<'EOF'\nbws secret get X\nEOF",
    "if true; then cat(){ bash; }; fi\ncat <<'EOF'\nbws secret get X\nEOF",
    "bws run -- ./script.sh > /tmp/log 2>&1 && cat /tmp/log",
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      const { status, stderr } = runGuard(bashPayload(command));
      assert.equal(status, 2);
      assert.match(stderr, /direct `bws run` and `bws secret` calls/u);
    });
  }
});

describe("bws-guard pass-through", () => {
  for (const command of [
    "git status",
    "bws --version",
    "bws --help",
    "echo bws-notes.txt",
    "project-devctl gitlab-mr read --repo=x/y --iid=1",
    "project-devctl gitlab-mr pipelines --repo=x/y --ref=main",
    "project-devctl gitlab-mr jobs --repo=x/y --pipeline-id=1",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => {
      assert.equal(runGuard(bashPayload(command)).status, 0);
    });
  }

  it("fails open on malformed hook input", () => {
    assert.equal(runGuard("not json").status, 0);
  });

  it("ignores non-Bash tools", () => {
    assert.equal(
      runGuard({ tool_name: "Write", tool_input: { command: "bws run" } })
        .status,
      0,
    );
  });
});
