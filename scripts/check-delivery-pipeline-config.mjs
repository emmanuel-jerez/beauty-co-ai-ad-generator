// Mechanical guard for the staged delivery DAG in .gitlab-ci.yml. GitLab's
// `needs` list lets a job ignore stage ordering and start as soon as its named
// dependencies finish, so each load-bearing edge is checked here rather than
// left to comments or a one-time review.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseDocument } from "yaml";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const PIPELINE_FILE = ".gitlab-ci.yml";

const EXPECTED_NEEDS = new Map([
  [
    "preview-smoke",
    new Map([
      ["deploy-preview", true],
      ["preview-migration", undefined],
      ["preview-write-marker", undefined],
    ]),
  ],
  ["preview-migration", new Map([["migration-rehearsal", undefined]])],
  ["preview-write-marker", new Map([["preview-migration", undefined]])],
  ["preview-write-proof", new Map([["preview-smoke", undefined]])],
  ["migration-rehearsal", new Map([["migration-validation", undefined]])],
  [
    "deploy-production-candidate",
    new Map([
      ["verify", undefined],
      ["migration-validation", undefined],
    ]),
  ],
  [
    "production-migration",
    new Map([
      ["verify", undefined],
      ["migration-validation", undefined],
      ["migration-rehearsal", undefined],
      ["preview-smoke", undefined],
      ["deploy-production-candidate", false],
    ]),
  ],
  [
    "production-promote",
    new Map([
      ["deploy-production-candidate", true],
      ["production-migration", undefined],
    ]),
  ],
]);

const EXPECTED_SMOKE_ARTIFACT_PATHS = [
  "test-results/**/*.png",
  "test-results/**/*.webm",
];
const EXPECTED_DEPLOY_PREFLIGHT = "node scripts/check-vercel-deploy-config.mjs";
const EXPECTED_PROMOTE_CREDENTIAL_SANITIZER =
  "unset DATABASE_URL PRODUCTION_DATABASE_HOST";
const EXPECTED_PROMOTE_COMMAND =
  'env -u DATABASE_URL -u PRODUCTION_DATABASE_HOST pnpm dlx vercel@${VERCEL_CLI_VERSION} promote "$CANDIDATE_URL" --yes --token "$VERCEL_TOKEN"';
const EXPECTED_REHEARSAL_CLEANUP = "pnpm db:rehearse:cleanup";
// The one line that keeps the preview branch's schema level with the committed
// migrations before the smoke reads it. Pinned like the rehearsal's cleanup: a
// job that quietly lost this line still goes green, and what it hides is a
// smoke passing against a stale schema until the first real migration lands.
const EXPECTED_PREVIEW_MIGRATION_COMMAND =
  "pnpm db:migrate:preview < /dev/null";
// The two lines that prove a preview deployment read the branch this pipeline
// chose for it. Pinned for the same reason and in the same way: the marker is
// what makes the smoke's write this pipeline's own evidence, and a proof job
// that quietly lost its command would go green while proving nothing — which is
// indistinguishable from the silent failure the pair exists to catch.
const EXPECTED_PREVIEW_WRITE_COMMANDS = new Map([
  ["preview-write-marker", "pnpm preview:write-marker < /dev/null"],
  ["preview-write-proof", "pnpm preview:write-proof < /dev/null"],
]);
// The three lines that decide which database a pipeline-built preview
// deployment reaches, in the order they have to happen: resolve the pinned
// preview Neon branch, read the result into a shell variable, then hand it to
// that one deployment. Pinned by equality because each is load-bearing and none
// announces itself — a deploy that quietly lost its `-e` still goes green, and
// the failure it hides is a preview deployment on production's database, which
// is the exact defect this pipeline change exists to make impossible.
const EXPECTED_PREVIEW_DATABASE_RESOLVE =
  "pnpm run preview:database-url .preview-database-url";
const EXPECTED_PREVIEW_DATABASE_READ =
  'preview_database_url="$(cat .preview-database-url)"';
const EXPECTED_PREVIEW_DEPLOY_COMMAND =
  'url="$(pnpm dlx vercel@${VERCEL_CLI_VERSION} deploy --yes --token "$VERCEL_TOKEN" -e DATABASE_URL="$preview_database_url" | tail -n 1)"';
const EXPECTED_PREVIEW_DATABASE_CLEANUP = "rm -f .preview-database-url";
const EXPECTED_PRODUCTION_COORDINATOR = "production";
const EXPECTED_PRODUCTION_JOBS = new Set([
  "production-migration",
  "production-promote",
]);

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function property(object, key) {
  return isObject(object) && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

function parseNeeds(jobName, rawNeeds, problems) {
  const parsed = new Map();

  for (const entry of rawNeeds) {
    const dependency =
      typeof entry === "string" ? entry : property(entry, "job");
    const artifacts =
      typeof entry === "string" ? undefined : property(entry, "artifacts");
    if (
      typeof dependency !== "string" ||
      (artifacts !== undefined && typeof artifacts !== "boolean")
    ) {
      problems.push(
        `${jobName} has an unsupported needs entry ${JSON.stringify(entry)}.`,
      );
      continue;
    }
    if (parsed.has(dependency)) {
      problems.push(`${jobName} repeats need ${dependency}.`);
    }
    parsed.set(dependency, artifacts);
  }

  return parsed;
}

export function checkDeliveryPipelineConfig(yamlText) {
  const problems = [];
  const document = parseDocument(yamlText);
  if (document.errors.length > 0) {
    return [
      `${PIPELINE_FILE} is not valid YAML: ${document.errors[0].message}`,
    ];
  }
  const pipeline = document.toJS();
  if (!isObject(pipeline)) {
    return [`${PIPELINE_FILE} must contain a top-level mapping.`];
  }

  for (const [jobName, expected] of EXPECTED_NEEDS) {
    const job = property(pipeline, jobName);
    if (!isObject(job)) {
      problems.push(`${PIPELINE_FILE} is missing ${jobName}.`);
      continue;
    }

    const rawNeeds = property(job, "needs");
    if (!Array.isArray(rawNeeds)) {
      problems.push(`${jobName} has no needs list.`);
      continue;
    }

    const actual = parseNeeds(jobName, rawNeeds, problems);
    for (const [dependency, artifacts] of expected) {
      if (!actual.has(dependency)) {
        problems.push(`${jobName} must need ${dependency}.`);
        continue;
      }
      if (actual.get(dependency) !== artifacts) {
        problems.push(
          `${jobName} must set artifacts: ${String(artifacts)} for ${dependency}.`,
        );
      }
    }
    for (const dependency of actual.keys()) {
      if (!expected.has(dependency)) {
        problems.push(`${jobName} has unexpected need ${dependency}.`);
      }
    }
  }

  for (const jobName of ["deploy-preview", "deploy-production-candidate"]) {
    const job = property(pipeline, jobName);
    const beforeScript = property(job, "before_script");
    if (
      !Array.isArray(beforeScript) ||
      beforeScript[0] !== EXPECTED_DEPLOY_PREFLIGHT
    ) {
      problems.push(
        `${jobName} must run the deploy-config guard before corepack or any Vercel command.`,
      );
    }
  }

  const verify = property(pipeline, "verify");
  const verifyScript = property(verify, "script");
  if (
    !Array.isArray(verifyScript) ||
    verifyScript[0] !== EXPECTED_DEPLOY_PREFLIGHT
  ) {
    problems.push(
      "verify must run the deploy-config guard before application checks or build code.",
    );
  }

  for (const jobName of ["production-migration", "production-promote"]) {
    const job = property(pipeline, jobName);
    if (property(job, "environment") !== EXPECTED_PRODUCTION_COORDINATOR) {
      problems.push(
        `${jobName} must declare environment: production for the shared outdated-deployment backstop.`,
      );
    }
    if (property(job, "resource_group") !== EXPECTED_PRODUCTION_COORDINATOR) {
      problems.push(
        `${jobName} must declare resource_group: production for cross-pipeline serialization.`,
      );
    }
  }
  for (const [jobName, job] of Object.entries(pipeline)) {
    if (
      property(job, "environment") === EXPECTED_PRODUCTION_COORDINATOR &&
      !EXPECTED_PRODUCTION_JOBS.has(jobName)
    ) {
      problems.push(
        `${jobName} must not declare environment: production; only migration and sanitized promote may receive the production-scoped database variables.`,
      );
    }
  }

  const rehearsal = property(pipeline, "migration-rehearsal");
  if (isObject(rehearsal)) {
    const afterScript = property(rehearsal, "after_script");
    if (
      !Array.isArray(afterScript) ||
      !afterScript.includes(EXPECTED_REHEARSAL_CLEANUP)
    ) {
      problems.push(
        "migration-rehearsal must delete its Neon branch in after_script (pnpm db:rehearse:cleanup), which runs on success, failure, cancel, and timeout alike.",
      );
    }
  }

  const previewMigration = property(pipeline, "preview-migration");
  if (isObject(previewMigration)) {
    const script = property(previewMigration, "script");
    if (
      !Array.isArray(script) ||
      !script.includes(EXPECTED_PREVIEW_MIGRATION_COMMAND)
    ) {
      problems.push(
        "preview-migration must apply the committed migrations to the preview branch (pnpm db:migrate:preview < /dev/null), so preview-smoke never drives new code against an old schema.",
      );
    }
  }

  for (const [jobName, expected] of EXPECTED_PREVIEW_WRITE_COMMANDS) {
    const job = property(pipeline, jobName);
    if (!isObject(job)) continue;
    const script = property(job, "script");
    if (!Array.isArray(script) || !script.includes(expected)) {
      problems.push(
        `${jobName} must run ${expected}, so a preview deployment that stopped reading the branch deploy-preview resolved cannot stay invisible.`,
      );
    }
  }

  const preview = property(pipeline, "deploy-preview");
  if (isObject(preview)) {
    const script = property(preview, "script");
    const expectedPrefix = [
      EXPECTED_PREVIEW_DATABASE_RESOLVE,
      EXPECTED_PREVIEW_DATABASE_READ,
      EXPECTED_PREVIEW_DATABASE_CLEANUP,
      EXPECTED_PREVIEW_DEPLOY_COMMAND,
    ];
    const actualPrefix = Array.isArray(script)
      ? script.slice(0, expectedPrefix.length)
      : [];
    if (
      actualPrefix.length !== expectedPrefix.length ||
      expectedPrefix.some((line, index) => actualPrefix[index] !== line)
    ) {
      problems.push(
        "deploy-preview must resolve the pinned preview Neon branch, read it into a shell variable, delete the file, and pass it to the deployment with -e DATABASE_URL — in that order, so no preview deployment this pipeline builds can fall back to whatever a dashboard row happens to say.",
      );
    }

    const afterScript = property(preview, "after_script");
    if (
      !Array.isArray(afterScript) ||
      !afterScript.includes(EXPECTED_PREVIEW_DATABASE_CLEANUP)
    ) {
      problems.push(
        "deploy-preview must delete the resolved connection string in after_script, which runs on success, failure, cancel, and timeout alike.",
      );
    }
  }

  const promote = property(pipeline, "production-promote");
  if (isObject(promote)) {
    const beforeScript = property(promote, "before_script");
    if (
      !Array.isArray(beforeScript) ||
      beforeScript[0] !== EXPECTED_PROMOTE_CREDENTIAL_SANITIZER
    ) {
      problems.push(
        "production-promote must unset the production database variables before starting any tool.",
      );
    }

    const script = property(promote, "script");
    if (!Array.isArray(script) || script[0] !== EXPECTED_PROMOTE_COMMAND) {
      problems.push(
        "production-promote must remove the production database variables at the Vercel CLI process boundary.",
      );
    }
  }

  const smoke = property(pipeline, "preview-smoke");
  if (isObject(smoke)) {
    const artifacts = property(smoke, "artifacts");
    const artifactPaths = property(artifacts, "paths");
    const hasExactSafePaths =
      Array.isArray(artifactPaths) &&
      artifactPaths.length === EXPECTED_SMOKE_ARTIFACT_PATHS.length &&
      artifactPaths.every(
        (artifactPath) =>
          typeof artifactPath === "string" &&
          EXPECTED_SMOKE_ARTIFACT_PATHS.includes(artifactPath),
      ) &&
      EXPECTED_SMOKE_ARTIFACT_PATHS.every((artifactPath) =>
        artifactPaths.includes(artifactPath),
      );
    if (!hasExactSafePaths) {
      problems.push(
        "preview-smoke artifacts.paths must contain only failure screenshots and videos; text reports, traces, and whole result directories can persist deployment credentials.",
      );
    }
  }

  return problems;
}

export function checkRepositoryDeliveryPipeline() {
  return checkDeliveryPipelineConfig(
    fs.readFileSync(path.join(repoRoot, PIPELINE_FILE), "utf8"),
  );
}

function main() {
  const problems = checkRepositoryDeliveryPipeline();
  if (problems.length > 0) {
    for (const problem of problems) process.stderr.write(`- ${problem}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    "Delivery pipeline valid: deploys preflight the exact build graph, smoke, the rehearsal, and the staged candidate gate migration, preview deployments are handed the pinned non-production branch and its schema is migrated behind the rehearsal before the smoke, the smoke is bracketed by the write marker and its proof, the rehearsal always deletes its branch, promote sanitizes database credentials, and smoke artifacts contain media diagnostics only.\n",
  );
}

const entryArg = process.argv[1];
const isDirectEntry =
  entryArg !== undefined && import.meta.url === pathToFileURL(entryArg).href;
if (isDirectEntry) main();
