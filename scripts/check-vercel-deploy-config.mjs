// Prove that Vercel can reach only the reviewed, migration-free package-script
// graph, and that its git integration deploys review branches but never main.
//
// The reference repository does the opposite on purpose: its `vercel.json`
// buildCommand runs `pnpm db:deploy:prod` before every production build, and a
// checker pins that string so the step cannot silently fall out. This project
// inverted that decision (invariant 11 in docs/AGENTS.md): production schema
// changes happen only in the manual `production-migration` job in
// `.gitlab-ci.yml`. The Git integration may build non-main branches so merge
// requests receive previews, while main deployments remain driven from the
// protected pipeline with the Vercel CLI. An absence/keyword scan cannot hold
// that inversion: an existing script such as `test:db` can migrate without
// containing an obvious spelling in the top-level build command. Instead, this
// checker pins every package script Vercel's install/build path may select or
// call to its exact reviewed value and rejects lifecycle hooks around that
// graph.
//
// What Vercel would actually run is decided by three surfaces this repository
// controls: `vercel.json` overrides (`buildCommand`, `installCommand`), the
// `vercel-build`/`now-build` package scripts Vercel prefers over `build`,
// install/build lifecycle hooks, and the exact package-script graph rooted at
// `build`, which is the framework-preset fallback. Each is held below.
// Dashboard-side overrides exist too and no repository file can see them; the
// operator half of this guarantee is recorded in README's delivery section.

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const VERCEL_CONFIG_PATH = "vercel.json";
const PACKAGE_JSON_PATH = "package.json";
const EXPECTED_PACKAGE_MANAGER = "pnpm@11.16.0";
const PROTECTED_MAIN_BRANCH = "main";

/** The one entry point allowed to carry a production migration. */
const EXPECTED_PROD_MIGRATE_SCRIPT = "tsx scripts/production-migrate-cli.ts";

/**
 * Exact package-script nodes reachable from Vercel's default install/build
 * lifecycle. Equality is the bounded contract: adding an alias such as
 * `test:db`, changing order, or inserting a command fails before a deploy job
 * invokes Vercel.
 */
const EXPECTED_VERCEL_SCRIPT_GRAPH = new Map([
  [
    "build",
    "pnpm vercel:check-deploy-config && pnpm agent:check && pnpm lint && pnpm check:db-test-entry-points && pnpm delivery:check-config && pnpm check:migration-safety && NITRO_PRESET=vercel react-router build && pnpm workflow:check-build-output && pnpm vercel:check-cron-config",
  ],
  [
    "agent:check",
    "prettier --check CLAUDE.md AGENTS.md README.md docs .agents/skills/beauty-co-ai-ad-generator .claude .codex && node scripts/agent-guidance/check.mjs && node --test eslint-rules/project-rules.test.js scripts/agent-guidance/check.test.mjs scripts/check-dependency-waiver-expiry.test.mjs scripts/documentation-gardener.test.mjs scripts/check-vercel-cron-config.test.mjs scripts/check-vercel-deploy-config.test.mjs scripts/check-delivery-pipeline-config.test.mjs scripts/check-migration-safety.test.mjs .claude/hooks/git-guard.test.mjs .claude/hooks/bws-guard.test.mjs .claude/scripts/secret-runner.test.mjs .codex/hooks/hooks.test.mjs .codex/scripts/secret-runner.test.mjs",
  ],
  ["lint", "eslint ."],
  ["check:db-test-entry-points", "tsx scripts/check-db-test-entry-points.ts"],
  ["delivery:check-config", "node scripts/check-delivery-pipeline-config.mjs"],
  ["check:migration-safety", "node scripts/check-migration-safety.mjs"],
  ["vercel:check-cron-config", "node scripts/check-vercel-cron-config.mjs"],
  ["vercel:check-deploy-config", "node scripts/check-vercel-deploy-config.mjs"],
  ["workflow:check-build-output", "tsx scripts/check-workflow-build-output.ts"],
  ["prepare", "husky"],
]);

/** Root lifecycle entries pnpm can execute during Vercel's install. */
const FORBIDDEN_INSTALL_LIFECYCLE_SCRIPTS = [
  "pnpm:devPreinstall",
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "prepublishOnly",
  "prepack",
  "postpack",
  "dependencies",
  "predependencies",
  "postdependencies",
];

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function property(object, key) {
  return isObject(object) && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

/**
 * Everything wrong with the deploy wiring, judged against `vercel.json` and
 * `package.json`. An empty array means Vercel's repository-controlled
 * install/build entry points equal the reviewed graph, non-main pushes can
 * produce review previews, and main pushes cannot trigger a Git deployment.
 */
export function findDeployConfigProblems(input) {
  const { vercelConfig, packageJson } = input;
  const problems = [];

  if (!isObject(vercelConfig)) {
    return [`${VERCEL_CONFIG_PATH} must be an object.`];
  }
  if (!isObject(packageJson)) {
    return [`${PACKAGE_JSON_PATH} must be an object.`];
  }

  for (const override of ["buildCommand", "installCommand"]) {
    if (property(vercelConfig, override) !== undefined) {
      problems.push(
        `${VERCEL_CONFIG_PATH} must not define ${override}: Vercel's build stays the framework default so it can never run a migration (invariant 11). If an override becomes genuinely necessary, extend this check to pin its exact migration-free value.`,
      );
    }
  }

  const git = property(vercelConfig, "git");
  const deploymentEnabled = property(git, "deploymentEnabled");
  if (
    !isObject(deploymentEnabled) ||
    Object.keys(deploymentEnabled).length !== 1 ||
    property(deploymentEnabled, PROTECTED_MAIN_BRANCH) !== false
  ) {
    problems.push(
      `${VERCEL_CONFIG_PATH} must set git.deploymentEnabled to exactly {"${PROTECTED_MAIN_BRANCH}":false}: Vercel's Git integration must deploy non-main branches for merge-request previews while protected ${PROTECTED_MAIN_BRANCH} stays under the GitLab delivery pipeline.`,
    );
  }

  const scripts = property(packageJson, "scripts");
  if (!isObject(scripts)) {
    problems.push(`${PACKAGE_JSON_PATH} must declare a scripts object.`);
    return problems;
  }

  if (property(packageJson, "packageManager") !== EXPECTED_PACKAGE_MANAGER) {
    problems.push(
      `${PACKAGE_JSON_PATH} packageManager must be ${JSON.stringify(EXPECTED_PACKAGE_MANAGER)} so Vercel selects the package manager whose exact lifecycle is held below.`,
    );
  }

  const forbiddenScripts = new Set([
    ...FORBIDDEN_INSTALL_LIFECYCLE_SCRIPTS,
    "prevercel-build",
    "vercel-build",
    "postvercel-build",
    "prenow-build",
    "now-build",
    "postnow-build",
  ]);
  for (const scriptName of EXPECTED_VERCEL_SCRIPT_GRAPH.keys()) {
    forbiddenScripts.add(`pre${scriptName}`);
    forbiddenScripts.add(`post${scriptName}`);
  }

  for (const scriptName of forbiddenScripts) {
    if (property(scripts, scriptName) !== undefined) {
      problems.push(
        `${PACKAGE_JSON_PATH} must not declare ${scriptName}: Vercel or pnpm can execute it before, after, or instead of the reviewed install/build graph.`,
      );
    }
  }

  for (const [scriptName, expected] of EXPECTED_VERCEL_SCRIPT_GRAPH) {
    if (property(scripts, scriptName) !== expected) {
      problems.push(
        `${PACKAGE_JSON_PATH} ${scriptName} must be exactly ${JSON.stringify(expected)} so Vercel can execute only the reviewed migration-free script graph (invariant 11).`,
      );
    }
  }

  if (property(scripts, "db:migrate:prod") !== EXPECTED_PROD_MIGRATE_SCRIPT) {
    problems.push(
      `${PACKAGE_JSON_PATH} db:migrate:prod must be ${JSON.stringify(EXPECTED_PROD_MIGRATE_SCRIPT)}, so the pipeline's manual migration job runs exactly the gated CLI the tests hold.`,
    );
  }

  return problems;
}

function readJson(relativePath) {
  const absolute = path.join(repoRoot, relativePath);
  try {
    return JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read ${relativePath}: ${message}`, {
      cause: error,
    });
  }
}

export function runCheck(io) {
  const { writeOut, writeError } = io;
  let problems;
  try {
    problems = findDeployConfigProblems({
      vercelConfig: readJson(VERCEL_CONFIG_PATH),
      packageJson: readJson(PACKAGE_JSON_PATH),
    });
  } catch (error) {
    writeError(
      `vercel-deploy-config: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      writeError(`vercel-deploy-config: ${problem}\n`);
    }
    return 1;
  }

  writeOut(
    "Vercel deploy config valid: the exact install/build script graph is pinned, non-main branches receive Git previews, main cannot Git-deploy, and db:migrate:prod is the gated CLI.\n",
  );
  return 0;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  process.exitCode = runCheck({
    writeOut: (text) => process.stdout.write(text),
    writeError: (text) => process.stderr.write(text),
  });
}
