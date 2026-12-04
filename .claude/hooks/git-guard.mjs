// PreToolUse guard for Bash tool calls. Enforces the repository's hard git
// rules deterministically instead of relying on prose instructions:
//   - never bypass Git hooks (--no-verify / -n on commit, --no-verify on push)
//   - never commit directly on main
//   - never push to main (branch arg or refspec target)
// Exit code 2 blocks the tool call and feeds stderr back to Claude.
//
// This is a deterministic backstop, not a security boundary: token-level
// matching can be evaded with exotic quoting, and it may over-block shell
// text (for example heredocs) that merely mentions a guarded git command.
// Over-blocking is the accepted failure direction.
import { execSync } from "node:child_process";
import console from "node:console";
import path from "node:path";
import process from "node:process";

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
  console.error(message);
  process.exit(2);
}

function stripQuotes(token) {
  return token.replace(/^["']|["']$/g, "");
}

function currentBranch(cwd) {
  try {
    return execSync("git branch --show-current", {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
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

// Inspect each simple command in the shell line separately so a guard match
// in one segment cannot be hidden behind chaining or pipes. Track `cd` and
// `git checkout/switch main` across segments so a chained
// `cd <main-checkout> && git commit` or `git checkout main && git commit`
// is still caught.
const segments = command.split(/&&|\|\||;|\||\n/);
let effectiveCwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
let switchedToMain = false;

for (const segment of segments) {
  // Strip subshell/group punctuation so `(git push origin main)` still
  // tokenizes as a git command.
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
      block(
        "Blocked by .claude/hooks/git-guard.mjs: git commit must not bypass hooks. Remove --no-verify/-n and let pre-commit hooks run.",
      );
    }
    if (switchedToMain || currentBranch(gitCwd) === "main") {
      block(
        "Blocked by .claude/hooks/git-guard.mjs: never commit directly on main. Create a feature/fix/docs/chore branch first.",
      );
    }
  }

  if (subcommand === "push") {
    if (rest.includes("--no-verify")) {
      block(
        "Blocked by .claude/hooks/git-guard.mjs: git push must not bypass hooks. Remove --no-verify and let pre-push hooks run.",
      );
    }
    if (rest.some(targetsMain)) {
      block(
        "Blocked by .claude/hooks/git-guard.mjs: never push to origin/main. Push the feature branch instead: git push -u origin HEAD.",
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
      (switchedToMain || currentBranch(gitCwd) === "main")
    ) {
      block(
        "Blocked by .claude/hooks/git-guard.mjs: never push while on main; the current branch would be pushed to origin/main. Switch to a feature branch first.",
      );
    }
  }
}

process.exit(0);
