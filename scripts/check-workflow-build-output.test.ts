import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findWorkflowBuildOutputProblems,
  normalizeWorkflowBuildOutputConfig,
  normalizeWorkflowFunctionSource,
  runWorkflowBuildOutputCheck,
  type WorkflowBuildOutputSnapshot,
} from "./check-workflow-build-output";

const FLOW = ".well-known/workflow/v1/flow.func/.vc-config.json";
const STEP = ".well-known/workflow/v1/step.func/.vc-config.json";
const WEBHOOK = ".well-known/workflow/v1/webhook/[token].func/.vc-config.json";
const WORKFLOW_REQUIRE_BANNER = [
  'import { createRequire as __wkfCreateRequire } from "node:module";',
  'if (typeof globalThis.require === "undefined") globalThis.require = __wkfCreateRequire(import.meta.url);',
].join("\n");
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function syntaxCheck(source: string): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, ["--check", "--input-type=module"], {
    encoding: "utf8",
    input: source,
  });
}

interface BuildOutputFixture {
  readonly repoRoot: string;
  readonly sourcePath: string;
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function createBuildOutputFixture(source: string): BuildOutputFixture {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "beauty-co-workflow-output-"));
  temporaryDirectories.push(repoRoot);
  const output = path.join(repoRoot, ".vercel/output");
  const functions = path.join(output, "functions");
  const complete = snapshot();

  writeJson(path.join(output, "config.json"), complete.config);
  for (const [relativePath, config] of Object.entries(
    complete.functionConfigs,
  )) {
    writeJson(path.join(functions, relativePath), config);
  }
  writeJson(
    path.join(functions, ".well-known/workflow/v1/manifest.json"),
    complete.workflowManifest,
  );

  const sourcePath = path.join(functions, "__server.func/index.mjs");
  writeFileSync(sourcePath, source);
  return { repoRoot, sourcePath };
}

function snapshot(
  overrides: Partial<WorkflowBuildOutputSnapshot> = {},
): WorkflowBuildOutputSnapshot {
  const queue = (topic: string) => ({
    maxDuration: "max",
    experimentalTriggers: [{ type: "queue/v2beta", topic }],
  });
  return {
    config: {
      routes: [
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
        { src: "/(.*)", dest: "/__server" },
      ],
    },
    functionConfigs: {
      [FLOW]: queue("__wkf_workflow_*"),
      [STEP]: queue("__wkf_step_*"),
      [WEBHOOK]: { runtime: "nodejs22.x" },
      "__server.func/.vc-config.json": { runtime: "nodejs24.x" },
      "api/cron/image-enrichment.func/.vc-config.json": {
        maxDuration: 300,
      },
      "api/cron/outbox-dispatch.func/.vc-config.json": {
        maxDuration: 300,
      },
      "api/cron/retrieval-projection.func/.vc-config.json": {
        maxDuration: 300,
      },
      "api/cron/storage-expiry.func/.vc-config.json": { maxDuration: 60 },
      "api/storage/uploads/handle.func/.vc-config.json": {
        maxDuration: 300,
      },
    },
    workflowFunctionPaths: [FLOW, STEP, WEBHOOK],
    workflowManifest: {
      workflows: {
        "workflows/compatibility.ts": {
          workflowCompatibilityProbe: {
            workflowId:
              "workflow//./workflows/compatibility//workflowCompatibilityProbe",
          },
        },
      },
    },
    hasPublicWorkflowManifest: false,
    ...overrides,
  };
}

function configRoutes(config: unknown): readonly unknown[] {
  if (
    typeof config === "object" &&
    config !== null &&
    "routes" in config &&
    Array.isArray(config.routes)
  ) {
    return config.routes;
  }
  throw new Error("The test snapshot must contain config.routes.");
}

describe("findWorkflowBuildOutputProblems", () => {
  it("accepts the complete React Router and Workflow artifact", () => {
    expect(findWorkflowBuildOutputProblems(snapshot())).toEqual([]);
  });

  it("rejects a workflow handler that lost its private queue trigger", () => {
    const complete = snapshot();
    const problems = findWorkflowBuildOutputProblems({
      ...complete,
      functionConfigs: {
        ...complete.functionConfigs,
        [FLOW]: { maxDuration: "max" },
      },
    });

    expect(problems).toContain(
      `${FLOW} must be a queue-only consumer for topic __wkf_workflow_*.`,
    );
  });

  it("rejects a public manifest or a missing React Router catch-all", () => {
    const complete = snapshot();
    const functionConfigs = { ...complete.functionConfigs };
    delete functionConfigs["__server.func/.vc-config.json"];

    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        functionConfigs,
        hasPublicWorkflowManifest: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        "The React Router catch-all function is missing.",
        "Workflow manifest must not be copied into Vercel static output.",
      ]),
    );
  });

  it("rejects an unexpected generated Workflow route", () => {
    const complete = snapshot();

    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        config: {
          routes: [
            ...configRoutes(complete.config),
            {
              src: "^\\/\\.well-known\\/workflow\\/v1\\/debug$",
              dest: "/.well-known/workflow/v1/debug",
            },
          ],
        },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Workflow output routes must be exactly"),
      ]),
    );
  });

  it("normalizes exact duplicate approved routes from repeated build passes", () => {
    const complete = snapshot();
    const routes = configRoutes(complete.config);
    const workflowRoutes = routes.slice(0, 3);
    const normalization = normalizeWorkflowBuildOutputConfig({
      routes: [...workflowRoutes, ...routes],
    });

    expect(normalization.removedExactDuplicateWorkflowRoutes).toBe(3);
    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        config: normalization.config,
      }),
    ).toEqual([]);
  });

  it("keeps a conflicting duplicate route visible to the validator", () => {
    const complete = snapshot();
    const routes = configRoutes(complete.config);
    const flow = routes[0];
    if (typeof flow !== "object" || flow === null || Array.isArray(flow)) {
      throw new Error("The test snapshot must contain a flow route object.");
    }

    const normalization = normalizeWorkflowBuildOutputConfig({
      routes: [{ ...flow, continue: true }, ...routes],
    });

    expect(normalization.removedExactDuplicateWorkflowRoutes).toBe(0);
    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        config: normalization.config,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Workflow output routes must be exactly"),
      ]),
    );
  });

  it("does not normalize repeated copies of an altered approved route", () => {
    const complete = snapshot();
    const routes = configRoutes(complete.config);
    const flow = routes[0];
    if (typeof flow !== "object" || flow === null || Array.isArray(flow)) {
      throw new Error("The test snapshot must contain a flow route object.");
    }
    const alteredFlow = { ...flow, continue: true };

    const normalization = normalizeWorkflowBuildOutputConfig({
      routes: [alteredFlow, alteredFlow, ...routes.slice(1)],
    });

    expect(normalization.removedExactDuplicateWorkflowRoutes).toBe(0);
    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        config: normalization.config,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Workflow output routes must be exactly"),
      ]),
    );
  });

  it("rejects an unexpected generated Workflow function", () => {
    const complete = snapshot();
    expect(
      findWorkflowBuildOutputProblems({
        ...complete,
        workflowFunctionPaths: [
          ...complete.workflowFunctionPaths,
          ".well-known/workflow/v1/debug.func/.vc-config.json",
        ],
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Workflow functions must be exactly"),
      ]),
    );
  });
});

describe("normalizeWorkflowFunctionSource", () => {
  it("collapses only repeated exact Workflow require banners", () => {
    const duplicated = [
      "globalThis.__nitro_main__ = import.meta.url;",
      WORKFLOW_REQUIRE_BANNER,
      WORKFLOW_REQUIRE_BANNER,
      "export {};",
    ].join("\n");

    expect(syntaxCheck(duplicated).status).not.toBe(0);

    const normalization = normalizeWorkflowFunctionSource(duplicated);

    expect(normalization.removedExactDuplicateRequireBanners).toBe(1);
    expect(normalization.source.match(/__wkfCreateRequire/g)).toHaveLength(2);
    expect(syntaxCheck(normalization.source).status).toBe(0);
  });

  it("leaves a changed upstream banner visible to the syntax gate", () => {
    const changedBanner = WORKFLOW_REQUIRE_BANNER.replace(
      'from "node:module"',
      "from 'node:module'",
    );
    const duplicated = [
      WORKFLOW_REQUIRE_BANNER,
      changedBanner,
      "export {};",
    ].join("\n");

    const normalization = normalizeWorkflowFunctionSource(duplicated);

    expect(normalization.removedExactDuplicateRequireBanners).toBe(0);
    expect(normalization.source).toBe(duplicated);
    expect(syntaxCheck(normalization.source).stderr).toContain(
      "SyntaxError: Identifier '__wkfCreateRequire' has already been declared",
    );
  });
});

describe("runWorkflowBuildOutputCheck", () => {
  it("persists exact banner normalization across generated function files", () => {
    const duplicated = [
      "globalThis.__nitro_main__ = import.meta.url;",
      WORKFLOW_REQUIRE_BANNER,
      WORKFLOW_REQUIRE_BANNER,
      "export {};",
    ].join("\n");
    const fixture = createBuildOutputFixture(duplicated);
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(runWorkflowBuildOutputCheck(fixture.repoRoot)).toBe(0);

    const persisted = readFileSync(fixture.sourcePath, "utf8");
    expect(persisted).toBe(normalizeWorkflowFunctionSource(duplicated).source);
    expect(syntaxCheck(persisted).status).toBe(0);
    expect(stdout).toHaveBeenCalledWith(
      expect.stringContaining(
        "Normalized 1 exact duplicate Workflow require banner(s) across 1 generated function source(s).",
      ),
    );
  });

  it("fails the real post-build command on an unfamiliar invalid banner", () => {
    const changedBanner = WORKFLOW_REQUIRE_BANNER.replace(
      'from "node:module"',
      "from 'node:module'",
    );
    const invalidSource = [
      WORKFLOW_REQUIRE_BANNER,
      changedBanner,
      "export {};",
    ].join("\n");
    const fixture = createBuildOutputFixture(invalidSource);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    expect(runWorkflowBuildOutputCheck(fixture.repoRoot)).toBe(1);
    expect(readFileSync(fixture.sourcePath, "utf8")).toBe(invalidSource);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining(
        "SyntaxError: Identifier '__wkfCreateRequire' has already been declared",
      ),
    );
  });
});
