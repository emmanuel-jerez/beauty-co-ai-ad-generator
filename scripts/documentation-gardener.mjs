import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const defaultRepoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const GARDENER_COMMANDS = Object.freeze({
  agentCheck: Object.freeze({
    command: "pnpm",
    args: Object.freeze(["agent:check"]),
  }),
  planLastChanged: Object.freeze({
    command: "git",
    args: Object.freeze(["log", "-1", "--format=%cI", "--"]),
  }),
});

export const GARDENER_ENVIRONMENT_KEYS = Object.freeze([
  "CI",
  "ComSpec",
  "FORCE_COLOR",
  "HOME",
  "NO_COLOR",
  "PATH",
  "PATHEXT",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
]);

export function gardenerChildEnvironment(environment = process.env) {
  return Object.fromEntries(
    GARDENER_ENVIRONMENT_KEYS.flatMap((key) =>
      environment[key] == null ? [] : [[key, environment[key]]],
    ),
  );
}

function within(parent, target) {
  const relative = path.relative(parent, target);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function trackedRelativePath(repoRoot, filename) {
  const relative = path.relative(repoRoot, filename);
  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new Error("Gardener Git reads require a path inside the repository.");
  }
  return relative.split(path.sep).join("/");
}

export function runGardenerCommand(name, options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const env = gardenerChildEnvironment(options.environment);
  if (name === "agentCheck") {
    const definition = GARDENER_COMMANDS.agentCheck;
    const result = spawnSync(definition.command, [...definition.args], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 5 * 1024 * 1024,
      shell: false,
      timeout: 120_000,
      env,
    });
    return {
      status: result.status === 0 ? "pass" : "fail",
      exitCode: result.status,
    };
  }

  if (name === "planLastChanged") {
    const filename = path.resolve(options.filename ?? "");
    const relative = trackedRelativePath(repoRoot, filename);
    const definition = GARDENER_COMMANDS.planLastChanged;
    const result = spawnSync(
      definition.command,
      [...definition.args, relative],
      {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024,
        shell: false,
        timeout: 5_000,
        env,
      },
    );
    if (result.status !== 0 || result.stdout.trim() === "") return null;
    const changedAt = new Date(result.stdout.trim());
    return Number.isNaN(changedAt.valueOf()) ? null : changedAt;
  }

  throw new Error(`Unsupported gardener command: ${String(name)}`);
}

function walk(root, predicate) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(root, entry.name);
    if (entry.isDirectory()) return walk(filename, predicate);
    return predicate(filename) ? [filename] : [];
  });
}

function markdownFiles(repoRoot) {
  const roots = [
    path.join(repoRoot, "AGENTS.md"),
    path.join(repoRoot, "CLAUDE.md"),
    path.join(repoRoot, "README.md"),
  ];
  for (const directory of [
    path.join(repoRoot, "docs"),
    path.join(repoRoot, ".agents", "skills", "beauty-co-ai-ad-generator"),
    path.join(repoRoot, ".claude"),
  ]) {
    roots.push(...walk(directory, (filename) => filename.endsWith(".md")));
  }
  return roots.filter((filename) => fs.existsSync(filename));
}

function relative(repoRoot, filename) {
  return path.relative(repoRoot, filename).split(path.sep).join("/");
}

function markdownAnchors(content) {
  const anchors = new Set();
  const counts = new Map();
  const headings = content.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gmu);
  for (const match of headings) {
    const base = match[1]
      .toLowerCase()
      .replace(/<[^>]*>/gu, "")
      .replace(/[`*_~]/gu, "")
      .replace(/[^\p{Letter}\p{Number}\s-]/gu, "")
      .trim()
      .replace(/\s+/gu, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

function brokenReferences(repoRoot, files) {
  const findings = [];
  for (const filename of files) {
    const content = fs.readFileSync(filename, "utf8");
    const links = content.matchAll(/\[[^\]]*\]\(([^)]+)\)/gu);
    for (const match of links) {
      let href = match[1].trim();
      if (href.startsWith("<") && href.endsWith(">")) href = href.slice(1, -1);
      if (/^(?:https?:|mailto:|#)/u.test(href)) continue;

      const hashIndex = href.indexOf("#");
      let targetText = hashIndex === -1 ? href : href.slice(0, hashIndex);
      let anchor = hashIndex === -1 ? null : href.slice(hashIndex + 1);
      try {
        targetText = decodeURIComponent(targetText);
        if (anchor) anchor = decodeURIComponent(anchor);
      } catch {
        findings.push(
          `${relative(repoRoot, filename)} has invalid link ${href}`,
        );
        continue;
      }
      const target = path.resolve(path.dirname(filename), targetText);
      if (!within(repoRoot, target) || !fs.existsSync(target)) {
        findings.push(`${relative(repoRoot, filename)} -> ${href}`);
        continue;
      }
      if (
        anchor &&
        target.endsWith(".md") &&
        !markdownAnchors(fs.readFileSync(target, "utf8")).has(
          anchor.toLowerCase(),
        )
      ) {
        findings.push(`${relative(repoRoot, filename)} -> ${href}`);
      }
    }
  }
  return findings;
}

function proseBlocks(content) {
  const withoutFrontmatter = content.replace(/^---\n[\s\S]*?\n---\n/u, "");
  const withoutCode = withoutFrontmatter.replace(/```[\s\S]*?```/gu, "");
  return withoutCode
    .split(/\n\s*\n/gu)
    .map((block) =>
      block
        .replace(/^#{1,6}\s+/gmu, "")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter(
      (block) =>
        block.length >= 160 &&
        !block.startsWith("|") &&
        !block.includes("http://") &&
        !block.includes("https://"),
    );
}

function duplicateGuidance(repoRoot, files) {
  const occurrences = new Map();
  for (const filename of files) {
    const seen = new Set();
    for (const block of proseBlocks(fs.readFileSync(filename, "utf8"))) {
      if (seen.has(block)) continue;
      seen.add(block);
      const locations = occurrences.get(block) ?? [];
      locations.push(relative(repoRoot, filename));
      occurrences.set(block, locations);
    }
  }

  return [...occurrences.entries()]
    .filter(([, locations]) => locations.length > 1)
    .map(([block, locations]) => {
      const summary = block.length > 90 ? `${block.slice(0, 87)}...` : block;
      return `${locations.join(", ")} — ${summary}`;
    });
}

function planStatus(content) {
  const match = content.match(
    /^[ \t]{2}status:[ \t]*(proposed|active|blocked|complete|in_progress)[ \t]*(?:#[^\n]*)?$/mu,
  );
  return match?.[1] ?? "unclassified";
}

function allRecordedProgressComplete(content) {
  const statuses = [
    ...content.matchAll(/^[ \t]{2}MR-[^:]+:[ \t]*(\w+)[ \t]*(?:#[^\n]*)?$/gmu),
  ].map((match) => match[1]);
  return (
    statuses.length > 0 && statuses.every((status) => status === "complete")
  );
}

function planFindings(repoRoot, options) {
  const findings = [];
  const planDir = path.join(repoRoot, "docs", "plans");
  const now = options.now ?? new Date();
  const staleDays = options.staleDays ?? 30;
  const lastChangedAt =
    options.lastChangedAt ??
    ((filename) =>
      runGardenerCommand("planLastChanged", { repoRoot, filename }));

  for (const filename of walk(planDir, (entry) => entry.endsWith(".md"))) {
    const content = fs.readFileSync(filename, "utf8");
    const status = planStatus(content);
    if (
      ["active", "in_progress"].includes(status) &&
      allRecordedProgressComplete(content)
    ) {
      findings.push(
        `${relative(repoRoot, filename)} records complete progress but status ${status}`,
      );
    }

    if (!["active", "in_progress", "unclassified"].includes(status)) continue;
    const changedAt = lastChangedAt(filename);
    if (!(changedAt instanceof Date) || Number.isNaN(changedAt.valueOf())) {
      findings.push(
        `${relative(repoRoot, filename)} is ${status} and has no attributable age`,
      );
      continue;
    }
    const ageDays = Math.floor(
      (now.valueOf() - changedAt.valueOf()) / 86_400_000,
    );
    if (ageDays > staleDays) {
      findings.push(
        `${relative(repoRoot, filename)} is ${status} and ${ageDays} days old`,
      );
    }
  }
  return findings;
}

function bounded(items, limit = 20) {
  if (items.length <= limit) return items;
  return [...items.slice(0, limit), `... ${items.length - limit} more`];
}

function section(title, items, empty) {
  const lines = [`## ${title}`, ""];
  if (items.length === 0) return [...lines, empty, ""];
  return [...lines, ...bounded(items).map((item) => `- ${item}`), ""];
}

export function collectGardenerReport(repoRoot, options = {}) {
  const root = path.resolve(repoRoot);
  const files = markdownFiles(root);
  const agentCheck =
    options.agentCheck ??
    runGardenerCommand("agentCheck", {
      repoRoot: root,
    });
  const broken = brokenReferences(root, files);
  const duplicates = duplicateGuidance(root, files);
  const plans = planFindings(root, options);
  const lines = [
    "# Documentation Gardener Report",
    "",
    `- Repository: \`${path.basename(root)}\``,
    `- Generated: \`${(options.now ?? new Date()).toISOString()}\``,
    `- Markdown files scanned: ${files.length}`,
    `- \`pnpm agent:check\`: ${agentCheck.status}`,
    "",
    ...section(
      "Broken Local References",
      broken,
      "None found. `pnpm agent:check` also validates repository guidance links.",
    ),
    ...section(
      "Duplicated Guidance",
      duplicates,
      "No exact duplicated long-form guidance found.",
    ),
    ...section(
      "Plan Lifecycle",
      plans,
      "No completed-active or stale plan finding.",
    ),
    "## Repository Agreement",
    "",
    agentCheck.status === "pass"
      ? "`pnpm agent:check` passed; its mechanically enforced local-reference, source-prose documentation-path, and fixed agent-contract path, command, schema, and hook checks agree with the current repository."
      : "`pnpm agent:check` failed; inspect its bounded local output before proposing documentation changes.",
    "",
    "## Boundaries",
    "",
    "The gardener executed only its fixed `pnpm agent:check` and read-only plan-age Git queries. Child commands received only an explicit non-secret runtime environment allowlist; secret-bearing and task-specific variables were not forwarded. It did not access secrets, databases, external platforms, production commands, schedules, merge actions, prompts, transcripts, tool payloads, raw command logs, or business data.",
    "",
  ];
  return {
    report: lines.join("\n"),
    agentCheckPassed: agentCheck.status === "pass",
    findingCount: broken.length + duplicates.length + plans.length,
  };
}

export function writeNewReport(repoRoot, output, report) {
  const root = path.resolve(repoRoot);
  const target = path.resolve(output);
  const tempRoot = path.resolve(os.tmpdir());
  if (!within(root, target) && !within(tempRoot, target)) {
    throw new Error(
      "Gardener reports must stay inside the worktree or OS temp directory.",
    );
  }
  if (!fs.existsSync(path.dirname(target))) {
    throw new Error("Gardener report parent directory must already exist.");
  }
  fs.writeFileSync(target, report, { encoding: "utf8", flag: "wx" });
  return target;
}

export function parseArguments(argv) {
  const options = { output: null, staleDays: 30 };
  for (const argument of argv) {
    if (argument === "--") continue;
    if (argument.startsWith("--output=")) {
      options.output = argument.slice("--output=".length);
      continue;
    }
    if (argument.startsWith("--stale-days=")) {
      const value = Number(argument.slice("--stale-days=".length));
      if (!Number.isInteger(value) || value < 1 || value > 365) {
        throw new Error("--stale-days must be an integer from 1 through 365.");
      }
      options.staleDays = value;
      continue;
    }
    throw new Error(`Unknown gardener argument: ${argument}`);
  }
  return options;
}

function main() {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = collectGardenerReport(defaultRepoRoot, {
      staleDays: options.staleDays,
    });
    if (options.output) {
      const target = writeNewReport(
        defaultRepoRoot,
        options.output,
        result.report,
      );
      process.stdout.write(`Documentation gardener report: ${target}\n`);
    } else {
      process.stdout.write(result.report);
    }
    if (!result.agentCheckPassed) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `documentation-gardener: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
