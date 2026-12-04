import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkDeliveryPipelineConfig,
  checkRepositoryDeliveryPipeline,
} from "./check-delivery-pipeline-config.mjs";

const validPipeline = `verify:
  script:
    - node scripts/check-vercel-deploy-config.mjs
    - build

deploy-preview:
  before_script:
    - node scripts/check-vercel-deploy-config.mjs
  script:
    - pnpm run preview:database-url .preview-database-url
    - preview_database_url="$(cat .preview-database-url)"
    - rm -f .preview-database-url
    - url="$(pnpm dlx vercel@\${VERCEL_CLI_VERSION} deploy --yes --token "$VERCEL_TOKEN" -e DATABASE_URL="$preview_database_url" | tail -n 1)"
    - echo "E2E_BASE_URL=$url" > deploy-preview.env
  after_script:
    - rm -f .preview-database-url

preview-smoke:
  needs:
    - job: deploy-preview
      artifacts: true
    - preview-migration
    - preview-write-marker
  script: smoke
  artifacts:
    paths:
      - test-results/**/*.png
      - test-results/**/*.webm

migration-rehearsal:
  needs:
    - migration-validation
  script: rehearse
  after_script:
    - corepack enable pnpm
    - pnpm db:rehearse:cleanup

deploy-production-candidate:
  needs:
    - verify
    - migration-validation
  before_script:
    - node scripts/check-vercel-deploy-config.mjs
  script: candidate

production-migration:
  needs:
    - verify
    - migration-validation
    - migration-rehearsal
    - preview-smoke
    - job: deploy-production-candidate
      artifacts: false
  environment: production
  resource_group: production
  script: migrate

production-promote:
  needs:
    - job: deploy-production-candidate
      artifacts: true
    - production-migration
  environment: production
  resource_group: production
  before_script:
    - unset DATABASE_URL PRODUCTION_DATABASE_HOST
  script:
    - env -u DATABASE_URL -u PRODUCTION_DATABASE_HOST pnpm dlx vercel@\${VERCEL_CLI_VERSION} promote "$CANDIDATE_URL" --yes --token "$VERCEL_TOKEN"

preview-migration:
  needs:
    - migration-rehearsal
  script:
    - pnpm db:migrate:preview < /dev/null

preview-write-marker:
  needs:
    - preview-migration
  script:
    - pnpm preview:write-marker < /dev/null

preview-write-proof:
  needs:
    - preview-smoke
  script:
    - pnpm preview:write-proof < /dev/null
`;

describe("check-delivery-pipeline-config", () => {
  it("accepts the complete staged delivery DAG", () => {
    assert.deepEqual(checkDeliveryPipelineConfig(validPipeline), []);
  });

  it("rejects a preview deploy that does not hand the deployment its own database", () => {
    // The mutation that matters: drop the -e and the deploy still succeeds, so
    // the deployment silently falls back to whatever a dashboard row says —
    // which is how every preview deployment came to read production.
    const pipeline = validPipeline.replace(
      ' -e DATABASE_URL="$preview_database_url"',
      "",
    );

    assert.equal(checkDeliveryPipelineConfig(pipeline).length, 1);
    assert.match(
      checkDeliveryPipelineConfig(pipeline)[0],
      /deploy-preview must resolve the pinned preview Neon branch/u,
    );
  });

  it("rejects a preview deploy that never resolves the pinned branch", () => {
    const pipeline = validPipeline.replace(
      "    - pnpm run preview:database-url .preview-database-url\n",
      "",
    );

    assert.equal(checkDeliveryPipelineConfig(pipeline).length, 1);
    assert.match(
      checkDeliveryPipelineConfig(pipeline)[0],
      /deploy-preview must resolve the pinned preview Neon branch/u,
    );
  });

  it("rejects a preview deploy that leaves the connection string behind", () => {
    const pipeline = validPipeline.replace(
      "  after_script:\n    - rm -f .preview-database-url\n",
      "",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "deploy-preview must delete the resolved connection string in after_script, which runs on success, failure, cancel, and timeout alike.",
    ]);
  });

  it("rejects a button that can unblock before the rehearsal succeeds", () => {
    const pipeline = validPipeline.replace("    - migration-rehearsal\n", "");

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-migration must need migration-rehearsal.",
    ]);
  });

  it("requires the rehearsal to always delete its Neon branch", () => {
    const pipeline = validPipeline.replace(
      "    - pnpm db:rehearse:cleanup\n",
      "",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "migration-rehearsal must delete its Neon branch in after_script (pnpm db:rehearse:cleanup), which runs on success, failure, cancel, and timeout alike.",
    ]);
  });

  it("rejects a smoke that can start before the preview schema is level", () => {
    const pipeline = validPipeline.replace(
      "      artifacts: true\n    - preview-migration\n",
      "      artifacts: true\n",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-smoke must need preview-migration.",
    ]);
  });

  it("rejects a smoke that signs in before the write marker is planted", () => {
    // The mutation that matters: without this edge the smoke can overwrite
    // nothing, and preview-write-proof then measures whichever pipeline last
    // happened to write — which is the "a row an earlier pipeline left behind"
    // answer the marker exists to rule out.
    const pipeline = validPipeline.replace(
      "    - preview-write-marker\n  script: smoke",
      "  script: smoke",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-smoke must need preview-write-marker.",
    ]);
  });

  it("keeps the write marker behind the preview migration", () => {
    const pipeline = validPipeline.replace(
      "preview-write-marker:\n  needs:\n    - preview-migration\n",
      "preview-write-marker:\n  needs: []\n",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-write-marker must need preview-migration.",
    ]);
  });

  it("keeps the write proof after the smoke that produces its evidence", () => {
    const pipeline = validPipeline.replace(
      "preview-write-proof:\n  needs:\n    - preview-smoke\n",
      "preview-write-proof:\n  needs:\n    - preview-migration\n",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline).sort(), [
      "preview-write-proof has unexpected need preview-migration.",
      "preview-write-proof must need preview-smoke.",
    ]);
  });

  for (const [jobName, command] of [
    ["preview-write-marker", "pnpm preview:write-marker < /dev/null"],
    ["preview-write-proof", "pnpm preview:write-proof < /dev/null"],
  ]) {
    it(`rejects a ${jobName} that stopped running its command`, () => {
      const pipeline = validPipeline.replace(
        `    - ${command}\n`,
        "    - echo skipped\n",
      );

      assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
        `${jobName} must run ${command}, so a preview deployment that stopped reading the branch deploy-preview resolved cannot stay invisible.`,
      ]);
    });
  }

  it("rejects a pipeline that dropped the write proof entirely", () => {
    // The mutation that matters: with the job gone the marker is planted, the
    // smoke overwrites it, and nobody ever asks — the pipeline is green and
    // proves exactly as much as it did before this pair existed.
    const pipeline = validPipeline.replace(
      "\npreview-write-proof:\n  needs:\n    - preview-smoke\n  script:\n    - pnpm preview:write-proof < /dev/null\n",
      "",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      ".gitlab-ci.yml is missing preview-write-proof.",
    ]);
  });

  it("keeps the preview migration behind the rehearsal", () => {
    const pipeline = validPipeline.replace(
      "preview-migration:\n  needs:\n    - migration-rehearsal\n",
      "preview-migration:\n  needs: []\n",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-migration must need migration-rehearsal.",
    ]);
  });

  it("rejects a preview migration that never applies the migrations", () => {
    const pipeline = validPipeline.replace(
      "    - pnpm db:migrate:preview < /dev/null\n",
      "    - echo skipped\n",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-migration must apply the committed migrations to the preview branch (pnpm db:migrate:preview < /dev/null), so preview-smoke never drives new code against an old schema.",
    ]);
  });

  it("rejects a pipeline that dropped the preview migration entirely", () => {
    // The mutation that matters: without the job the smoke still runs and still
    // passes, against whatever schema the branch was last left at.
    const pipeline = validPipeline.replace(
      "\npreview-migration:\n  needs:\n    - migration-rehearsal\n  script:\n    - pnpm db:migrate:preview < /dev/null\n",
      "",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      ".gitlab-ci.yml is missing preview-migration.",
    ]);
  });

  it("keeps the production environment off the rehearsal job", () => {
    const pipeline = validPipeline.replace(
      "migration-rehearsal:\n  needs:",
      "migration-rehearsal:\n  environment: production\n  needs:",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "migration-rehearsal must not declare environment: production; only migration and sanitized promote may receive the production-scoped database variables.",
    ]);
  });

  it("rejects migration that can start before the candidate succeeds", () => {
    const pipeline = validPipeline.replace(
      "    - job: deploy-production-candidate\n      artifacts: false\n",
      "",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-migration must need deploy-production-candidate.",
    ]);
  });

  it("keeps the candidate artifact out of the credentialed migration job", () => {
    const pipeline = validPipeline.replace(
      "      artifacts: false",
      "      artifacts: true",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-migration must set artifacts: false for deploy-production-candidate.",
    ]);
  });

  it("requires promote to receive the exact staged candidate artifact", () => {
    const pipeline = validPipeline.replace(
      "      artifacts: true\n    - production-migration",
      "      artifacts: false\n    - production-migration",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-promote must set artifacts: true for deploy-production-candidate.",
    ]);
  });

  it("requires every deploy job to preflight the build graph first", () => {
    for (const jobName of ["deploy-preview", "deploy-production-candidate"]) {
      const pipeline = validPipeline.replace(
        `${jobName}:\n  ${
          jobName === "deploy-production-candidate"
            ? "needs:\n    - verify\n    - migration-validation\n  "
            : ""
        }before_script:\n    - node scripts/check-vercel-deploy-config.mjs`,
        `${jobName}:\n  ${
          jobName === "deploy-production-candidate"
            ? "needs:\n    - verify\n    - migration-validation\n  "
            : ""
        }before_script:\n    - corepack enable pnpm`,
      );

      assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
        `${jobName} must run the deploy-config guard before corepack or any Vercel command.`,
      ]);
    }
  });

  it("requires verify to preflight before application and build code", () => {
    const pipeline = validPipeline.replace(
      "  script:\n    - node scripts/check-vercel-deploy-config.mjs\n    - build",
      "  script:\n    - build\n    - node scripts/check-vercel-deploy-config.mjs",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "verify must run the deploy-config guard before application checks or build code.",
    ]);
  });

  it("requires one production environment and resource group", () => {
    const pipeline = validPipeline
      .replace("  environment: production", "  environment: staging")
      .replace("  resource_group: production", "  resource_group: staging");

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-migration must declare environment: production for the shared outdated-deployment backstop.",
      "production-migration must declare resource_group: production for cross-pipeline serialization.",
    ]);
  });

  it("keeps production-scoped database variables out of every other job", () => {
    const pipeline = `${validPipeline}\nunrelated-job:\n  environment: production\n  script: inspect\n`;

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "unrelated-job must not declare environment: production; only migration and sanitized promote may receive the production-scoped database variables.",
    ]);
  });

  it("requires promote to discard database credentials before every tool", () => {
    const pipeline = validPipeline.replace(
      "    - unset DATABASE_URL PRODUCTION_DATABASE_HOST",
      "    - corepack enable pnpm",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-promote must unset the production database variables before starting any tool.",
    ]);
  });

  it("requires the Vercel CLI subprocess to repeat credential removal", () => {
    const pipeline = validPipeline.replace(
      "env -u DATABASE_URL -u PRODUCTION_DATABASE_HOST pnpm dlx",
      "pnpm dlx",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "production-promote must remove the production database variables at the Vercel CLI process boundary.",
    ]);
  });

  it("rejects the whole smoke result directory as a credential-bearing artifact", () => {
    const pipeline = validPipeline.replace(
      "      - test-results/**/*.png\n      - test-results/**/*.webm",
      "      - test-results/",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-smoke artifacts.paths must contain only failure screenshots and videos; text reports, traces, and whole result directories can persist deployment credentials.",
    ]);
  });

  it("rejects the Playwright HTML report as a credential-bearing artifact", () => {
    const pipeline = validPipeline.replace(
      "      - test-results/**/*.webm",
      "      - test-results/**/*.webm\n      - playwright-report/",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), [
      "preview-smoke artifacts.paths must contain only failure screenshots and videos; text reports, traces, and whole result directories can persist deployment credentials.",
    ]);
  });

  it("accepts equivalent flow-style YAML syntax", () => {
    const pipeline = validPipeline.replace(
      "    - preview-smoke",
      "    - { job: preview-smoke }",
    );

    assert.deepEqual(checkDeliveryPipelineConfig(pipeline), []);
  });

  it("fails closed when the pipeline is not valid YAML", () => {
    const problems = checkDeliveryPipelineConfig("production-migration: [");

    assert.equal(problems.length, 1);
    assert.match(problems[0], /not valid YAML/u);
  });

  it("accepts the repository pipeline", () => {
    assert.deepEqual(checkRepositoryDeliveryPipeline(), []);
  });
});
