import assert from "node:assert/strict";
import test from "node:test";

import { findDeployConfigProblems } from "./check-vercel-deploy-config.mjs";

const EXPECTED_BUILD_SCRIPT =
  "pnpm vercel:check-deploy-config && pnpm agent:check && pnpm lint && pnpm check:db-test-entry-points && pnpm delivery:check-config && pnpm check:migration-safety && NITRO_PRESET=vercel react-router build && pnpm workflow:check-build-output && pnpm vercel:check-cron-config";
const EXPECTED_AGENT_CHECK_SCRIPT =
  "prettier --check CLAUDE.md AGENTS.md README.md docs .agents/skills/beauty-co-ai-ad-generator .claude .codex && node scripts/agent-guidance/check.mjs && node --test eslint-rules/project-rules.test.js scripts/agent-guidance/check.test.mjs scripts/check-dependency-waiver-expiry.test.mjs scripts/documentation-gardener.test.mjs scripts/check-vercel-cron-config.test.mjs scripts/check-vercel-deploy-config.test.mjs scripts/check-delivery-pipeline-config.test.mjs scripts/check-migration-safety.test.mjs .claude/hooks/git-guard.test.mjs .claude/hooks/bws-guard.test.mjs .claude/scripts/secret-runner.test.mjs .codex/hooks/hooks.test.mjs .codex/scripts/secret-runner.test.mjs";

function vercelConfig(overrides = {}) {
  return {
    git: { deploymentEnabled: { main: false } },
    crons: [],
    ...overrides,
  };
}

function packageJson(scriptOverrides = {}) {
  return {
    packageManager: "pnpm@11.16.0",
    scripts: {
      build: EXPECTED_BUILD_SCRIPT,
      "agent:check": EXPECTED_AGENT_CHECK_SCRIPT,
      lint: "eslint .",
      "check:db-test-entry-points": "tsx scripts/check-db-test-entry-points.ts",
      "delivery:check-config":
        "node scripts/check-delivery-pipeline-config.mjs",
      "check:migration-safety": "node scripts/check-migration-safety.mjs",
      "vercel:check-cron-config": "node scripts/check-vercel-cron-config.mjs",
      "vercel:check-deploy-config":
        "node scripts/check-vercel-deploy-config.mjs",
      "workflow:check-build-output":
        "tsx scripts/check-workflow-build-output.ts",
      prepare: "husky",
      "db:migrate": "drizzle-kit migrate",
      "db:migrate:prod": "tsx scripts/production-migrate-cli.ts",
      ...scriptOverrides,
    },
  };
}

test("accepts the exact migration-free script graph", () => {
  assert.deepEqual(
    findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson(),
    }),
    [],
  );
});

test("rejects a buildCommand override, whatever it contains", () => {
  // The realistic regression: porting the reference repository's vercel.json,
  // whose buildCommand runs `pnpm db:deploy:prod` before every build.
  const problems = findDeployConfigProblems({
    vercelConfig: vercelConfig({ buildCommand: "pnpm build" }),
    packageJson: packageJson(),
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /must not define buildCommand/u);
});

test("rejects an installCommand override", () => {
  const problems = findDeployConfigProblems({
    vercelConfig: vercelConfig({ installCommand: "pnpm install" }),
    packageJson: packageJson(),
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /must not define installCommand/u);
});

test("pins the package manager whose lifecycle is held", () => {
  for (const packageManager of [undefined, "pnpm@12.0.0", "npm@11.0.0"]) {
    const input = packageJson();
    input.packageManager = packageManager;
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: input,
    });

    assert.equal(problems.length, 1, String(packageManager));
    assert.match(problems[0], /packageManager must be/u);
  }
});

test("pins Git previews to non-main branches", () => {
  for (const git of [
    undefined,
    {},
    { deploymentEnabled: false },
    { deploymentEnabled: true },
    { deploymentEnabled: { main: true } },
    { deploymentEnabled: { main: false, dev: false } },
    { deploymentEnabled: { dev: false } },
  ]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig({ git }),
      packageJson: packageJson(),
    });
    assert.equal(problems.length, 1, JSON.stringify(git));
    assert.match(problems[0], /git\.deploymentEnabled/u);
  }
});

test("rejects alternate Vercel build entry points and their hooks", () => {
  for (const name of [
    "prevercel-build",
    "vercel-build",
    "postvercel-build",
    "prenow-build",
    "now-build",
    "postnow-build",
  ]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson({ [name]: "react-router build" }),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], new RegExp(`must not declare ${name}`, "u"));
  }
});

test("rejects every direct change to the exact build command", () => {
  for (const build of [
    `pnpm test:db && ${EXPECTED_BUILD_SCRIPT}`,
    `${EXPECTED_BUILD_SCRIPT} && pnpm test:db`,
    EXPECTED_BUILD_SCRIPT.replace("pnpm vercel:check-deploy-config && ", ""),
    EXPECTED_BUILD_SCRIPT.replace("pnpm lint && ", ""),
  ]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson({ build }),
    });
    assert.equal(problems.length, 1, build);
    assert.match(problems[0], /build must be exactly/u);
  }
});

test("rejects an indirect migration-capable build alias", () => {
  const problems = findDeployConfigProblems({
    vercelConfig: vercelConfig(),
    packageJson: packageJson({ "agent:check": "pnpm test:db" }),
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /agent:check must be exactly/u);
});

test("rejects install and graph lifecycle hooks", () => {
  for (const name of [
    "pnpm:devPreinstall",
    "preinstall",
    "postinstall",
    "postprepare",
    "prebuild",
    "postbuild",
    "preagent:check",
    "postvercel:check-deploy-config",
  ]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson({ [name]: "pnpm test:db" }),
    });
    assert.equal(problems.length, 1, name);
    assert.match(problems[0], new RegExp(`must not declare ${name}`, "u"));
  }
});

test("rejects changes to every reachable named script", () => {
  for (const name of [
    "agent:check",
    "lint",
    "check:db-test-entry-points",
    "delivery:check-config",
    "check:migration-safety",
    "vercel:check-cron-config",
    "vercel:check-deploy-config",
    "prepare",
  ]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson({ [name]: "pnpm test:db" }),
    });
    assert.equal(problems.length, 1, name);
    assert.match(problems[0], new RegExp(`${name} must be exactly`, "u"));
  }
});

test("rejects a missing or renamed gated migration script", () => {
  for (const value of [undefined, "drizzle-kit migrate"]) {
    const problems = findDeployConfigProblems({
      vercelConfig: vercelConfig(),
      packageJson: packageJson({ "db:migrate:prod": value }),
    });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /db:migrate:prod must be/u);
  }
});

test("rejects a package.json with no scripts at all", () => {
  const problems = findDeployConfigProblems({
    vercelConfig: vercelConfig(),
    packageJson: {},
  });

  assert.equal(problems.length, 1);
  assert.match(problems[0], /scripts object/u);
});

test("reports every problem rather than stopping at the first", () => {
  const problems = findDeployConfigProblems({
    vercelConfig: vercelConfig({
      buildCommand: "pnpm db:deploy:prod && pnpm build",
      git: undefined,
    }),
    packageJson: packageJson({
      build: "pnpm test:db && react-router build",
      "db:migrate:prod": undefined,
    }),
  });

  assert.equal(problems.length, 4);
});

test("rejects non-object inputs by naming the file", () => {
  assert.match(
    findDeployConfigProblems({ vercelConfig: null, packageJson: {} })[0],
    /vercel\.json must be an object/u,
  );
  assert.match(
    findDeployConfigProblems({ vercelConfig: {}, packageJson: [] })[0],
    /package\.json must be an object/u,
  );
});
