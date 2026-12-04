// PreToolUse guard for Bash tool calls that mention Bitwarden Secrets Manager.
// Claude agents do not run `bws run` or `bws secret` directly. They write an
// executable wrapper with the Write tool, then invoke the repository's bounded
// secret runner as one standalone Bash command. The runner owns stdout/stderr
// capture, so the guard never has to interpret redirects, heredocs, functions,
// aliases, or the rest of Bash's grammar.
//
// This remains a deterministic accident-prevention backstop, not a security
// boundary against deliberately obfuscated commands. Conservative false
// positives are intentional: Bash text that mentions a guarded bws command
// belongs in a file written through a non-Bash tool.
import console from "node:console";
import process from "node:process";

const RUNNER_PATH = ".claude/scripts/secret-runner.mjs";
const RUNNER_PREFIX =
  'node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" ';
const GUARDED_BWS_INVOCATION = /\bbws\b[\s\S]*\b(?:run|secret)\b/u;
const ABSOLUTE_SAFE_PATH = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/u;

let raw = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  raw += chunk;
}

let input;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}

if (input.tool_name !== "Bash") {
  process.exit(0);
}
const command = input.tool_input?.command;
if (typeof command !== "string") {
  process.exit(0);
}

function block(message) {
  console.error(`Blocked by .claude/hooks/bws-guard.mjs: ${message}`);
  process.exit(2);
}

function isSafeAbsolutePath(value) {
  if (!ABSOLUTE_SAFE_PATH.test(value)) return false;
  return value
    .split("/")
    .every((segment) => segment !== "." && segment !== "..");
}

function isExactRunnerInvocation(value) {
  if (!value.startsWith(RUNNER_PREFIX) || /[\r\n]/u.test(value)) return false;
  const wrapperPath = value.slice(RUNNER_PREFIX.length);
  return isSafeAbsolutePath(wrapperPath);
}

if (command.includes(RUNNER_PATH)) {
  if (isExactRunnerInvocation(command)) {
    process.exit(0);
  }
  block(
    "the secret runner must be the entire command and accept one unquoted absolute wrapper path; chaining, pipes, redirects, substitutions, extra arguments, and alternate spellings are refused.",
  );
}

// Quote removal and ordinary backslash removal deliberately increase false
// positives while covering the common split spellings an agent may produce.
// The supported behavior is still bounded by the one exact runner command
// above; this normalization is not an attempt to reproduce Bash parsing.
const normalized = command
  .replace(/\\\r?\n/gu, "")
  .replace(/\\(?=[A-Za-z])/gu, "")
  .replace(/["']/gu, "");

if (GUARDED_BWS_INVOCATION.test(normalized)) {
  block(
    'direct `bws run` and `bws secret` calls are refused even when redirected or written inside a heredoc. Write an executable wrapper with the Write tool, then run: node "$CLAUDE_PROJECT_DIR/.claude/scripts/secret-runner.mjs" /absolute/path/to/wrapper-script',
  );
}

process.exit(0);
