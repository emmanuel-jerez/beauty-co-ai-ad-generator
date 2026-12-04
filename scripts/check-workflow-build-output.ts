import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const OUTPUT_DIRECTORY = ".vercel/output";
const WORKFLOW_REQUIRE_BANNER = [
  'import { createRequire as __wkfCreateRequire } from "node:module";',
  'if (typeof globalThis.require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);',
].join("\n");

const EXPECTED_FUNCTIONS = {
  flow: ".well-known/workflow/v1/flow.func/.vc-config.json",
  step: ".well-known/workflow/v1/step.func/.vc-config.json",
  webhook: ".well-known/workflow/v1/webhook/[token].func/.vc-config.json",
  app: "__server.func/.vc-config.json",
  imageEnrichment: "api/cron/image-enrichment.func/.vc-config.json",
  outboxDispatch: "api/cron/outbox-dispatch.func/.vc-config.json",
  retrievalProjection: "api/cron/retrieval-projection.func/.vc-config.json",
  storageExpiry: "api/cron/storage-expiry.func/.vc-config.json",
  uploadHandle: "api/storage/uploads/handle.func/.vc-config.json",
} as const;

const WORKFLOW_FUNCTION_ALLOWLIST = [
  EXPECTED_FUNCTIONS.flow,
  EXPECTED_FUNCTIONS.step,
  EXPECTED_FUNCTIONS.webhook,
] as const;

const WORKFLOW_ROUTE_ALLOWLIST = [
  {
    src: "^\\/\\.well-known\\/workflow\\/v1\\/flow$",
    dest: "/.well-known/workflow/v1/flow",
  },
  {
    src: "^\\/\\.well-known\\/workflow\\/v1\\/step$",
    dest: "/.well-known/workflow/v1/step",
  },
  {
    src: "^\\/\\.well-known\\/workflow\\/v1\\/webhook\\/([^\\/]+)$",
    dest: "/.well-known/workflow/v1/webhook/[token]",
  },
] as const;

export interface WorkflowBuildOutputSnapshot {
  readonly config: unknown;
  readonly functionConfigs: Readonly<Record<string, unknown>>;
  readonly workflowFunctionPaths: readonly string[];
  readonly workflowManifest: unknown;
  readonly hasPublicWorkflowManifest: boolean;
}

export interface WorkflowBuildOutputNormalization {
  readonly config: unknown;
  readonly removedExactDuplicateWorkflowRoutes: number;
}

export interface WorkflowFunctionSourceNormalization {
  readonly source: string;
  readonly removedExactDuplicateRequireBanners: number;
}

/**
 * The production Sentry build plugins can cause Nitro's Workflow builder to
 * run more than once. The upstream builder prepends its routes on every pass,
 * so repeated passes leave byte-for-byte duplicate approved routes in the
 * Vercel artifact. Collapse only those exact duplicates before validation;
 * distinct options, destinations, and unapproved routes remain visible to the
 * fail-closed checks below.
 */
export function normalizeWorkflowBuildOutputConfig(
  config: unknown,
): WorkflowBuildOutputNormalization {
  const routes = property(config, "routes");
  if (!isRecord(config) || !Array.isArray(routes)) {
    return { config, removedExactDuplicateWorkflowRoutes: 0 };
  }

  const approvedFingerprints = new Set(
    WORKFLOW_ROUTE_ALLOWLIST.map((route) => JSON.stringify(route)),
  );
  const seenApprovedRoutes = new Set<string>();
  const normalizedRoutes: unknown[] = [];
  let removedExactDuplicateWorkflowRoutes = 0;

  for (const route of routes) {
    const fingerprint = JSON.stringify(route);
    if (fingerprint === undefined || !approvedFingerprints.has(fingerprint)) {
      normalizedRoutes.push(route);
      continue;
    }
    if (seenApprovedRoutes.has(fingerprint)) {
      removedExactDuplicateWorkflowRoutes += 1;
      continue;
    }

    seenApprovedRoutes.add(fingerprint);
    normalizedRoutes.push(route);
  }

  if (removedExactDuplicateWorkflowRoutes === 0) {
    return { config, removedExactDuplicateWorkflowRoutes: 0 };
  }

  return {
    config: { ...config, routes: normalizedRoutes },
    removedExactDuplicateWorkflowRoutes,
  };
}

/**
 * The repeated production build pass also asks Workflow's Nitro adapter to add
 * its Node require banner more than once. Rolldown emits every copy with this
 * exact spelling, and two copies declare the same import binding in one module.
 * Remove only repeated byte-for-byte copies; a changed upstream banner remains
 * untouched and the syntax check below fails closed instead of guessing at it.
 */
export function normalizeWorkflowFunctionSource(
  source: string,
): WorkflowFunctionSourceNormalization {
  let hasSeenRequireBanner = false;
  let removedExactDuplicateRequireBanners = 0;
  const normalizedSource = source.replaceAll(
    WORKFLOW_REQUIRE_BANNER,
    (banner: string): string => {
      if (!hasSeenRequireBanner) {
        hasSeenRequireBanner = true;
        return banner;
      }

      removedExactDuplicateRequireBanners += 1;
      return "";
    },
  );

  return {
    source: normalizedSource,
    removedExactDuplicateRequireBanners,
  };
}

export function findWorkflowBuildOutputProblems(
  snapshot: WorkflowBuildOutputSnapshot,
): readonly string[] {
  const problems: string[] = [];
  const routes = property(snapshot.config, "routes");
  if (!Array.isArray(routes)) {
    problems.push("Vercel output config must contain a routes array.");
  } else {
    requireExactWorkflowRoutes(routes, problems);
    requireRoute(routes, "/(.*)", "/__server", problems);
  }

  requireExactWorkflowFunctions(snapshot.workflowFunctionPaths, problems);

  requireQueueFunction(
    snapshot,
    EXPECTED_FUNCTIONS.flow,
    "__wkf_workflow_*",
    problems,
  );
  requireQueueFunction(
    snapshot,
    EXPECTED_FUNCTIONS.step,
    "__wkf_step_*",
    problems,
  );

  const webhook = snapshot.functionConfigs[EXPECTED_FUNCTIONS.webhook];
  if (!isRecord(webhook)) {
    problems.push("Workflow webhook function config is missing.");
  } else if (property(webhook, "experimentalTriggers") !== undefined) {
    problems.push(
      "Workflow webhook must be an HTTP token route, not a queue consumer.",
    );
  }

  if (!isRecord(snapshot.functionConfigs[EXPECTED_FUNCTIONS.app])) {
    problems.push("The React Router catch-all function is missing.");
  }

  for (const [functionPath, expectedDuration] of [
    [EXPECTED_FUNCTIONS.imageEnrichment, 300],
    [EXPECTED_FUNCTIONS.outboxDispatch, 300],
    [EXPECTED_FUNCTIONS.retrievalProjection, 300],
    [EXPECTED_FUNCTIONS.storageExpiry, 60],
    [EXPECTED_FUNCTIONS.uploadHandle, 300],
  ] as const) {
    const functionConfig = snapshot.functionConfigs[functionPath];
    if (!isRecord(functionConfig)) {
      problems.push(`Expected Vercel function ${functionPath} is missing.`);
    } else if (property(functionConfig, "maxDuration") !== expectedDuration) {
      problems.push(
        `${functionPath} must retain maxDuration ${String(expectedDuration)}.`,
      );
    }
  }

  const workflows = property(snapshot.workflowManifest, "workflows");
  const compatibilityFile = property(workflows, "workflows/compatibility.ts");
  const compatibility = property(
    compatibilityFile,
    "workflowCompatibilityProbe",
  );
  if (
    property(compatibility, "workflowId") !==
    "workflow//./workflows/compatibility//workflowCompatibilityProbe"
  ) {
    problems.push(
      "Workflow manifest must contain the no-sensitive-data compatibility probe.",
    );
  }

  if (snapshot.hasPublicWorkflowManifest) {
    problems.push(
      "Workflow manifest must not be copied into Vercel static output.",
    );
  }

  return problems;
}

function requireQueueFunction(
  snapshot: WorkflowBuildOutputSnapshot,
  functionPath: string,
  topic: string,
  problems: string[],
): void {
  const config = snapshot.functionConfigs[functionPath];
  if (!isRecord(config)) {
    problems.push(`Workflow queue function ${functionPath} is missing.`);
    return;
  }
  if (property(config, "maxDuration") !== "max") {
    problems.push(`${functionPath} must use Vercel's maximum duration.`);
  }

  const triggers = property(config, "experimentalTriggers");
  if (
    !Array.isArray(triggers) ||
    triggers.length !== 1 ||
    !isRecord(triggers[0]) ||
    property(triggers[0], "type") !== "queue/v2beta" ||
    property(triggers[0], "topic") !== topic
  ) {
    problems.push(
      `${functionPath} must be a queue-only consumer for topic ${topic}.`,
    );
  }
}

function requireExactWorkflowRoutes(
  routes: readonly unknown[],
  problems: string[],
): void {
  const actual = routes
    .filter((route: unknown) => {
      const src = property(route, "src");
      const dest = property(route, "dest");
      return (
        (typeof src === "string" && mentionsWorkflowProtocol(src)) ||
        (typeof dest === "string" && mentionsWorkflowProtocol(dest))
      );
    })
    .map(routeIdentity)
    .sort();
  const expected = WORKFLOW_ROUTE_ALLOWLIST.map(routeIdentity).sort();

  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    problems.push(
      `Workflow output routes must be exactly the queue-only flow/step endpoints and capability-token webhook; expected ${expected.join(
        ", ",
      )}, found ${actual.join(", ") || "none"}.`,
    );
  }
}

function mentionsWorkflowProtocol(value: string): boolean {
  return value
    .replaceAll("\\/", "/")
    .replaceAll("\\.", ".")
    .includes("/.well-known/workflow/");
}

function requireExactWorkflowFunctions(
  workflowFunctionPaths: readonly string[],
  problems: string[],
): void {
  const actual = [...workflowFunctionPaths].sort();
  const expected = [...WORKFLOW_FUNCTION_ALLOWLIST].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    problems.push(
      `Workflow functions must be exactly ${expected.join(
        ", ",
      )}; found ${actual.join(", ") || "none"}.`,
    );
  }
}

function routeIdentity(route: unknown): string {
  return `${String(property(route, "src"))} -> ${String(
    property(route, "dest"),
  )}`;
}

function requireRoute(
  routes: readonly unknown[],
  src: string,
  dest: string,
  problems: string[],
): void {
  const found = routes.some(
    (route: unknown) =>
      property(route, "src") === src && property(route, "dest") === dest,
  );
  if (!found)
    problems.push(`Vercel output route ${src} -> ${dest} is missing.`);
}

function property(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function findFunctionConfigs(
  directory: string,
  relativeDirectory = "",
): readonly string[] {
  if (!existsSync(directory)) return [];

  const paths: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      paths.push(...findFunctionConfigs(absolutePath, relativePath));
    } else if (entry.isFile() && entry.name === ".vc-config.json") {
      paths.push(relativePath);
    }
  }
  return paths;
}

function findFunctionSourcePaths(directory: string): readonly string[] {
  if (!existsSync(directory)) return [];

  const paths: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      paths.push(...findFunctionSourcePaths(absolutePath));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))
    ) {
      paths.push(absolutePath);
    }
  }
  return paths;
}

function loadSnapshot(repoRoot: string): WorkflowBuildOutputSnapshot {
  const output = path.join(repoRoot, OUTPUT_DIRECTORY);
  const functions = path.join(output, "functions");
  const functionConfigs: Record<string, unknown> = {};
  for (const functionPath of Object.values(EXPECTED_FUNCTIONS)) {
    const absolutePath = path.join(functions, functionPath);
    if (existsSync(absolutePath)) {
      functionConfigs[functionPath] = readJson(absolutePath);
    }
  }

  return {
    config: readJson(path.join(output, "config.json")),
    functionConfigs,
    workflowFunctionPaths: findFunctionConfigs(
      path.join(functions, ".well-known/workflow"),
      ".well-known/workflow",
    ),
    workflowManifest: readJson(
      path.join(functions, ".well-known/workflow/v1/manifest.json"),
    ),
    hasPublicWorkflowManifest: existsSync(
      path.join(output, "static/.well-known/workflow/v1/manifest.json"),
    ),
  };
}

function normalizePersistedConfig(repoRoot: string): number {
  const configPath = path.join(repoRoot, OUTPUT_DIRECTORY, "config.json");
  const normalization = normalizeWorkflowBuildOutputConfig(
    readJson(configPath),
  );
  if (normalization.removedExactDuplicateWorkflowRoutes > 0) {
    writeFileSync(
      configPath,
      `${JSON.stringify(normalization.config, null, 2)}\n`,
    );
  }
  return normalization.removedExactDuplicateWorkflowRoutes;
}

interface PersistedFunctionSourceCheck {
  readonly normalizedFunctionSources: number;
  readonly removedExactDuplicateRequireBanners: number;
  readonly syntaxProblems: readonly string[];
}

function normalizeAndCheckPersistedFunctionSources(
  repoRoot: string,
): PersistedFunctionSourceCheck {
  const functionsDirectory = path.join(repoRoot, OUTPUT_DIRECTORY, "functions");
  const sourcePaths = findFunctionSourcePaths(functionsDirectory);
  let normalizedFunctionSources = 0;
  let removedExactDuplicateRequireBanners = 0;

  for (const sourcePath of sourcePaths) {
    const source = readFileSync(sourcePath, "utf8");
    const normalization = normalizeWorkflowFunctionSource(source);
    if (normalization.removedExactDuplicateRequireBanners === 0) continue;

    writeFileSync(sourcePath, normalization.source);
    normalizedFunctionSources += 1;
    removedExactDuplicateRequireBanners +=
      normalization.removedExactDuplicateRequireBanners;
  }

  const syntaxProblems: string[] = [];
  for (const sourcePath of sourcePaths) {
    const result = spawnSync(process.execPath, ["--check", sourcePath], {
      encoding: "utf8",
    });
    const relativePath = path.relative(repoRoot, sourcePath);
    if (result.error !== undefined) {
      syntaxProblems.push(
        `Could not syntax-check generated function ${relativePath}: ${result.error.message}`,
      );
      continue;
    }
    if (result.status !== 0) {
      const diagnostic =
        result.stderr.trim() ||
        result.stdout.trim() ||
        `node --check exited with status ${String(result.status)}`;
      syntaxProblems.push(
        `Generated function ${relativePath} is not valid JavaScript:\n${diagnostic}`,
      );
    }
  }

  return {
    normalizedFunctionSources,
    removedExactDuplicateRequireBanners,
    syntaxProblems,
  };
}

export function runWorkflowBuildOutputCheck(repoRoot: string): number {
  let problems: readonly string[];
  let removedExactDuplicateWorkflowRoutes: number;
  let functionSourceCheck: PersistedFunctionSourceCheck;
  try {
    removedExactDuplicateWorkflowRoutes = normalizePersistedConfig(repoRoot);
    functionSourceCheck = normalizeAndCheckPersistedFunctionSources(repoRoot);
    problems = [
      ...findWorkflowBuildOutputProblems(loadSnapshot(repoRoot)),
      ...functionSourceCheck.syntaxProblems,
    ];
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`workflow-build-output: ${message}\n`);
    return 1;
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      process.stderr.write(`workflow-build-output: ${problem}\n`);
    }
    return 1;
  }

  if (removedExactDuplicateWorkflowRoutes > 0) {
    process.stdout.write(
      `Normalized ${String(removedExactDuplicateWorkflowRoutes)} exact duplicate Workflow route(s) emitted by repeated build passes.\n`,
    );
  }

  if (functionSourceCheck.removedExactDuplicateRequireBanners > 0) {
    process.stdout.write(
      `Normalized ${String(functionSourceCheck.removedExactDuplicateRequireBanners)} exact duplicate Workflow require banner(s) across ${String(functionSourceCheck.normalizedFunctionSources)} generated function source(s).\n`,
    );
  }

  process.stdout.write(
    "Workflow build output valid: React Router, syntax-valid generated functions, the exact queue-only flow/step and capability-token webhook surface, manifest, and existing duration functions coexist.\n",
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  process.exitCode = runWorkflowBuildOutputCheck(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  );
}
