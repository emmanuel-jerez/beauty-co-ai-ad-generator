// Codex PreToolUse guard for Bash tool calls. Enforces the repository's hard
// rules deterministically instead of relying on prose instructions:
//   - never bypass Git hooks (--no-verify / -n on commit, --no-verify on push)
//   - never commit directly on main
//   - never push to main (branch arg, refspec target, or implicit
//     current-branch push from a main checkout)
//   - never let `bws run` / `bws secret` output reach the transcript: direct
//     calls are refused and one repository-owned runner captures both streams
//
// This is the Codex twin of the two Claude hooks under `.claude/hooks/`.
// Same philosophy: a deterministic backstop, not a security boundary.
// Token-level matching can be evaded with exotic quoting, and it may
// over-block shell text that merely mentions a guarded command. Over-blocking
// is the accepted failure direction.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";

function defaultResolveBranch(cwd) {
  const result = spawnSync("git", ["-C", cwd, "branch", "--show-current"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

function allow() {
  return { allowed: true, reason: null };
}

function deny(reason) {
  return { allowed: false, reason };
}

export function invalidEventFinding() {
  return deny(
    "Blocked by .codex/hooks/pre-tool-use.mjs: the hook event was malformed, so the command policy could not be evaluated.",
  );
}

function stripQuotes(token) {
  return token.replace(/^["']|["']$/g, "");
}

// Git global options that consume the next token as their value, so the
// subcommand finder must skip them (`git -C /repo push ...`).
const globalOptionsWithValue = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--exec-path",
  "--namespace",
]);

function parseGitInvocation(args) {
  let cwdOverride = null;
  let index = 0;
  while (index < args.length) {
    const token = args[index];
    if (!token.startsWith("-")) {
      break;
    }
    if (token === "-C") {
      cwdOverride = stripQuotes(args[index + 1] ?? "") || null;
      index += 2;
      continue;
    }
    if (token.startsWith("-C") && token.length > 2) {
      cwdOverride = stripQuotes(token.slice(2)) || null;
      index += 1;
      continue;
    }
    if (globalOptionsWithValue.has(token)) {
      index += 2;
      continue;
    }
    index += 1;
  }
  return {
    subcommand: args[index],
    rest: args.slice(index + 1),
    cwdOverride,
  };
}

function targetsMain(token) {
  const ref = stripQuotes(token).replace(/^\+/, "");
  return (
    ref === "main" ||
    ref === "origin/main" ||
    ref === "refs/heads/main" ||
    ref === "heads/main" ||
    ref.endsWith(":main") ||
    ref.endsWith(":refs/heads/main") ||
    ref.endsWith(":heads/main")
  );
}

// Push-subcommand options that consume the next token as their value, so the
// refspec finder must skip them (`git push -o ci.skip origin HEAD`).
const pushOptionsWithValue = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

function pushPositionals(rest) {
  const positionals = [];
  let index = 0;
  while (index < rest.length) {
    const token = rest[index];
    if (pushOptionsWithValue.has(token)) {
      index += 2;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    positionals.push(stripQuotes(token).replace(/^\+/, ""));
    index += 1;
  }
  return positionals;
}

function evaluateGit(command, { cwd, resolveBranch }) {
  const segments = command.split(/&&|\|\||;|\||\n/);
  let effectiveCwd = cwd;
  let switchedToMain = false;

  for (const segment of segments) {
    const tokens = segment
      .trim()
      .split(/\s+/)
      .map((token) => token.replace(/^[({]+|[)}]+$/g, ""));

    if (tokens[0] === "cd" && tokens[1]) {
      const target = stripQuotes(tokens[1]);
      if (!target.startsWith("-")) {
        effectiveCwd = path.resolve(effectiveCwd, target);
      }
      continue;
    }

    const gitIndex = tokens.indexOf("git");
    if (gitIndex === -1) {
      continue;
    }
    const { subcommand, rest, cwdOverride } = parseGitInvocation(
      tokens.slice(gitIndex + 1),
    );
    const gitCwd = cwdOverride
      ? path.resolve(effectiveCwd, cwdOverride)
      : effectiveCwd;

    if (subcommand === "checkout" || subcommand === "switch") {
      const branchTarget = rest.find((token) => !token.startsWith("-"));
      switchedToMain =
        branchTarget !== undefined
          ? stripQuotes(branchTarget) === "main"
          : switchedToMain;
    }

    if (subcommand === "commit") {
      if (rest.includes("--no-verify") || rest.includes("-n")) {
        return deny(
          "Blocked by .codex/hooks/pre-tool-use.mjs: git commit must not bypass hooks. Remove --no-verify/-n and let pre-commit hooks run.",
        );
      }
      if (switchedToMain || resolveBranch(gitCwd) === "main") {
        return deny(
          "Blocked by .codex/hooks/pre-tool-use.mjs: never commit directly on main. Create a feature/fix/docs/chore branch first.",
        );
      }
    }

    if (subcommand === "push") {
      if (rest.includes("--no-verify")) {
        return deny(
          "Blocked by .codex/hooks/pre-tool-use.mjs: git push must not bypass hooks. Remove --no-verify and let pre-push hooks run.",
        );
      }
      if (rest.some(targetsMain)) {
        return deny(
          "Blocked by .codex/hooks/pre-tool-use.mjs: never push to origin/main. Push the feature branch instead: git push -u origin HEAD.",
        );
      }
      // A push with no refspec (or only HEAD) pushes the current branch, so
      // `git push` / `git push origin HEAD` from a main checkout targets main
      // without ever naming it.
      const refspecs = pushPositionals(rest).slice(1);
      const pushesCurrentBranch =
        refspecs.length === 0 || refspecs.every((ref) => ref === "HEAD");
      if (
        pushesCurrentBranch &&
        (switchedToMain || resolveBranch(gitCwd) === "main")
      ) {
        return deny(
          "Blocked by .codex/hooks/pre-tool-use.mjs: never push while on main; the current branch would be pushed to origin/main. Switch to a feature branch first.",
        );
      }
    }
  }

  return allow();
}

const SECRET_RUNNER_PATH = fileURLToPath(
  new URL("../scripts/secret-runner.mjs", import.meta.url),
);
const SECRET_RUNNER_PREFIX = `node ${JSON.stringify(SECRET_RUNNER_PATH)} `;
const SECRET_RUNNER_FRAGMENT = ".codex/scripts/secret-runner.mjs";
const GUARDED_BWS_INVOCATION = /\bbws\b[\s\S]*\b(?:run|secret)\b/u;
const ABSOLUTE_SAFE_PATH = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/u;

function isSafeAbsolutePath(value) {
  if (!ABSOLUTE_SAFE_PATH.test(value)) return false;
  return value
    .split("/")
    .every((segment) => segment !== "." && segment !== "..");
}

function isExactSecretRunnerInvocation(command) {
  if (!command.startsWith(SECRET_RUNNER_PREFIX) || /[\r\n]/u.test(command)) {
    return false;
  }
  return isSafeAbsolutePath(command.slice(SECRET_RUNNER_PREFIX.length));
}

function evaluateBws(command) {
  if (
    command.includes(SECRET_RUNNER_PATH) ||
    command.includes(SECRET_RUNNER_FRAGMENT)
  ) {
    if (isExactSecretRunnerInvocation(command)) return allow();
    return deny(
      "Blocked by .codex/hooks/pre-tool-use.mjs: the secret runner must be the entire command and accept one unquoted absolute wrapper path; chaining, pipes, redirects, substitutions, extra arguments, and alternate runner locations are refused.",
    );
  }

  // This normalization deliberately covers ordinary split spellings without
  // attempting to reproduce Bash. The only supported secret-backed success
  // path is the exact runner invocation above.
  const normalized = command
    .replace(/\\\r?\n/gu, "")
    .replace(/\\(?=[A-Za-z])/gu, "")
    .replace(/["']/gu, "");

  if (GUARDED_BWS_INVOCATION.test(normalized)) {
    return deny(
      `Blocked by .codex/hooks/pre-tool-use.mjs: direct \`bws run\` and \`bws secret\` calls are refused even when redirected. Write an executable wrapper with a file-writing tool, then run: ${SECRET_RUNNER_PREFIX}/absolute/path/to/wrapper-script`,
    );
  }

  return allow();
}

export function evaluateCommand(command, { cwd, resolveBranch }) {
  const gitFinding = evaluateGit(command, {
    cwd,
    resolveBranch: resolveBranch ?? defaultResolveBranch,
  });
  if (!gitFinding.allowed) return gitFinding;
  return evaluateBws(command);
}

export function handlePreToolUse(input, dependencies = {}) {
  if (
    input?.hook_event_name !== "PreToolUse" ||
    input?.tool_name !== "Bash" ||
    typeof input?.tool_input?.command !== "string" ||
    typeof input?.cwd !== "string" ||
    (input.tool_input.workdir !== undefined &&
      typeof input.tool_input.workdir !== "string")
  ) {
    return invalidEventFinding();
  }

  const commandCwd =
    input.tool_input.workdir === undefined
      ? input.cwd
      : path.resolve(input.cwd, input.tool_input.workdir);

  return evaluateCommand(input.tool_input.command, {
    cwd: commandCwd,
    resolveBranch: dependencies.resolveBranch,
  });
}

function denyOutput(finding) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: finding.reason,
    },
  };
}

function main() {
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    const finding = handlePreToolUse(input);
    if (!finding.allowed) {
      process.stdout.write(`${JSON.stringify(denyOutput(finding))}\n`);
    }
  } catch {
    process.stdout.write(
      `${JSON.stringify(denyOutput(invalidEventFinding()))}\n`,
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
