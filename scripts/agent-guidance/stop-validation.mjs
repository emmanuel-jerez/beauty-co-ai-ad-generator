import { spawnSync } from "node:child_process";
import path from "node:path";

export const REMEDIATION =
  "Agent configuration or shared guidance changed, but `pnpm agent:check` did not pass. Fix the reported issue and rerun the check before stopping.";

export function needsAgentValidation(changedPaths) {
  return changedPaths.some(
    (filename) =>
      filename === "AGENTS.md" ||
      filename === "CLAUDE.md" ||
      filename === "docs/AGENTS.md" ||
      filename === "docs/codex-specialist-agents.md" ||
      filename.startsWith("docs/plans/") ||
      filename.startsWith("scripts/agent-guidance/") ||
      filename.startsWith(".agents/skills/beauty-co-ai-ad-generator/") ||
      filename === ".codex/config.toml" ||
      filename === ".codex/hooks.json" ||
      filename.startsWith(".codex/hooks/") ||
      filename.startsWith(".codex/scripts/") ||
      filename.startsWith(".codex/agents/") ||
      filename === ".claude/settings.json" ||
      filename.startsWith(".claude/hooks/") ||
      filename.startsWith(".claude/scripts/") ||
      filename.startsWith(".claude/skills/") ||
      filename.startsWith(".claude/agents/"),
  );
}

export function parseChangedPaths(statusOutput) {
  const paths = [];
  const entries = statusOutput.split("\0").filter(Boolean);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    paths.push(entry.slice(3));
    const isRenameOrCopy =
      ["R", "C"].includes(entry[0]) || ["R", "C"].includes(entry[1]);
    if (isRenameOrCopy && entries[index + 1]) {
      paths.push(entries[index + 1]);
      index += 1;
    }
  }
  return paths;
}

function changedPaths(repoRoot) {
  const result = spawnSync(
    "git",
    ["-C", repoRoot, "status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { encoding: "utf8", timeout: 5_000 },
  );
  if (result.status !== 0) throw new Error("Unable to inspect changed files.");
  return parseChangedPaths(result.stdout);
}

function findRepoRoot(cwd) {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  if (result.status !== 0) throw new Error("Unable to find repository root.");
  return path.resolve(result.stdout.trim());
}

function runAgentCheck(repoRoot) {
  const result = spawnSync("pnpm", ["agent:check"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 110_000,
  });
  return {
    passed: result.status === 0,
    summary: [result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n")
      .split("\n")
      .filter(Boolean)
      .slice(-8)
      .join("\n"),
  };
}

export function handleStop(input, dependencies = {}) {
  if (
    input?.hook_event_name !== "Stop" ||
    typeof input?.cwd !== "string" ||
    typeof input?.stop_hook_active !== "boolean"
  ) {
    return { continue: false, reason: REMEDIATION };
  }
  if (input.stop_hook_active) return { continue: true, reason: null };

  try {
    const repoRoot =
      dependencies.findRepoRoot?.(input.cwd) ?? findRepoRoot(input.cwd);
    const paths =
      dependencies.changedPaths?.(repoRoot) ?? changedPaths(repoRoot);
    if (!needsAgentValidation(paths)) {
      return { continue: true, reason: null };
    }
    const validation =
      dependencies.runAgentCheck?.(repoRoot) ?? runAgentCheck(repoRoot);
    if (validation.passed) return { continue: true, reason: null };
    const detail = validation.summary ? `\n\n${validation.summary}` : "";
    return { continue: false, reason: `${REMEDIATION}${detail}` };
  } catch {
    return { continue: false, reason: REMEDIATION };
  }
}
