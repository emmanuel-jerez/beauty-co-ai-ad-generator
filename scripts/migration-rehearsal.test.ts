import { describe, expect, it, vi } from "vitest";

import {
  assertMigrationRehearsalAllowed,
  buildMigrationRehearsalContext,
  cleanupMigrationRehearsal,
  runMigrationRehearsal,
  type MigrationRehearsalCleanupDependencies,
  type MigrationRehearsalContext,
  type MigrationRehearsalDependencies,
} from "./migration-rehearsal";

const API_KEY = "fake-neon-api-key";
const PROJECT_ID = "fake-project-id";
const PRODUCTION_BRANCH_ID = "br-production-parent";
const CHILD_BRANCH_ID = "br-rehearsal-child";
const CONNECTION_URI =
  "postgres://neondb_owner:fake-branch-password@ep-child.example.neon.tech/neondb";
const FROZEN_NOW = new Date("2026-08-21T12:00:00.000Z");

/** Every signal set the way the main-pipeline rehearsal job sets them. */
function rehearsalContext(
  overrides: Partial<MigrationRehearsalContext> = {},
): MigrationRehearsalContext {
  return {
    gitlabCi: "true",
    pipelineSource: "push",
    commitBranch: "main",
    refProtected: "true",
    jobId: "4242",
    neonApiKey: API_KEY,
    neonProjectId: PROJECT_ID,
    neonProductionBranchId: PRODUCTION_BRANCH_ID,
    ...overrides,
  };
}

interface RecordedRequest {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

function parseJson(text: string): unknown {
  return JSON.parse(text);
}

/** A fetch fake that serves queued response factories and records requests. */
function fakeFetch(
  factories: (() => Response)[],
  options: { repeatLast?: boolean } = {},
): { fetchImpl: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const factory =
      factories.length > 1 || options.repeatLast !== true
        ? factories.shift()
        : factories[0];
    if (factory === undefined) {
      throw new Error(`Unexpected fetch call to ${String(input)}`);
    }
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? parseJson(init.body) : undefined,
    });
    return factory();
  };
  return { fetchImpl, requests };
}

function jsonResponse(status: number, body: unknown): () => Response {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

interface CreateBodyOverrides {
  id?: string;
  parentId?: string;
  isDefault?: boolean;
  currentState?: string;
  connectionUri?: string | undefined;
}

function createResponseBody(overrides: CreateBodyOverrides = {}): unknown {
  const connectionUri =
    "connectionUri" in overrides ? overrides.connectionUri : CONNECTION_URI;
  return {
    branch: {
      id: overrides.id ?? CHILD_BRANCH_ID,
      parent_id: overrides.parentId ?? PRODUCTION_BRANCH_ID,
      default: overrides.isDefault ?? false,
      current_state: overrides.currentState ?? "ready",
    },
    connection_uris:
      connectionUri === undefined ? [] : [{ connection_uri: connectionUri }],
  };
}

function branchReadBody(currentState: string): unknown {
  return {
    branch: {
      id: CHILD_BRANCH_ID,
      parent_id: PRODUCTION_BRANCH_ID,
      default: false,
      current_state: currentState,
    },
  };
}

function runDependencies(fetchImpl: typeof fetch): {
  dependencies: MigrationRehearsalDependencies;
  logs: string[];
  events: string[];
} {
  const logs: string[] = [];
  const events: string[] = [];
  return {
    dependencies: {
      fetchImpl,
      migrate: vi.fn(async (databaseUrl: string): Promise<void> => {
        events.push(`migrate:${databaseUrl}`);
      }),
      log: (message: string): void => {
        logs.push(message);
      },
      saveBranchId: vi.fn((branchId: string): void => {
        events.push(`save:${branchId}`);
      }),
      now: (): Date => FROZEN_NOW,
      sleep: vi.fn(async (): Promise<void> => {}),
    },
    logs,
    events,
  };
}

function cleanupDependencies(
  fetchImpl: typeof fetch,
  savedBranchId: string | undefined,
): {
  dependencies: MigrationRehearsalCleanupDependencies;
  logs: string[];
  clearBranchId: ReturnType<typeof vi.fn>;
} {
  const logs: string[] = [];
  const clearBranchId = vi.fn();
  return {
    dependencies: {
      fetchImpl,
      log: (message: string): void => {
        logs.push(message);
      },
      loadBranchId: (): string | undefined => savedBranchId,
      clearBranchId,
    },
    logs,
    clearBranchId,
  };
}

describe("buildMigrationRehearsalContext", () => {
  it("reads every gate signal and Neon coordinate from the environment", () => {
    expect(
      buildMigrationRehearsalContext({
        GITLAB_CI: "true",
        CI_PIPELINE_SOURCE: "push",
        CI_COMMIT_BRANCH: "main",
        CI_COMMIT_REF_PROTECTED: "true",
        CI_JOB_ID: "4242",
        NEON_API_KEY: API_KEY,
        NEON_PROJECT_ID: PROJECT_ID,
        NEON_PRODUCTION_BRANCH_ID: PRODUCTION_BRANCH_ID,
      }),
    ).toEqual(rehearsalContext());
  });
});

describe("assertMigrationRehearsalAllowed", () => {
  const refusals: [string, Partial<MigrationRehearsalContext>, RegExp][] = [
    ["outside GitLab CI", { gitlabCi: undefined }, /GITLAB_CI is unset/u],
    [
      "in a merge-request pipeline",
      { pipelineSource: "merge_request_event" },
      /CI_PIPELINE_SOURCE must be "push"/u,
    ],
    [
      "on a non-main branch",
      { commitBranch: "feat/migration-rehearsal" },
      /CI_COMMIT_BRANCH must equal "main"/u,
    ],
    [
      "on an unprotected ref",
      { refProtected: "false" },
      /not a protected ref/u,
    ],
    ["without a job id", { jobId: undefined }, /CI_JOB_ID is unset/u],
    ["without the API key", { neonApiKey: "" }, /NEON_API_KEY is unset/u],
    [
      "without the project id",
      { neonProjectId: undefined },
      /NEON_PROJECT_ID is unset/u,
    ],
    [
      "without the pinned production branch id",
      { neonProductionBranchId: "  " },
      /NEON_PRODUCTION_BRANCH_ID is unset/u,
    ],
  ];

  for (const [name, overrides, expected] of refusals) {
    it(`refuses ${name}`, () => {
      expect(() =>
        assertMigrationRehearsalAllowed(rehearsalContext(overrides)),
      ).toThrow(expected);
    });
  }

  it("accepts the main-pipeline rehearsal job's signals", () => {
    expect(() =>
      assertMigrationRehearsalAllowed(rehearsalContext()),
    ).not.toThrow();
  });
});

describe("runMigrationRehearsal", () => {
  it("refuses before any Neon call when the gate fails", async () => {
    const { fetchImpl, requests } = fakeFetch([]);
    const { dependencies } = runDependencies(fetchImpl);

    await expect(
      runMigrationRehearsal(
        rehearsalContext({ gitlabCi: undefined }),
        dependencies,
      ),
    ).rejects.toThrow(/GITLAB_CI is unset/u);
    expect(requests).toEqual([]);
    expect(dependencies.migrate).not.toHaveBeenCalled();
  });

  it("creates a TTL-bounded child of the pinned parent, records its id, then migrates it", async () => {
    const { fetchImpl, requests } = fakeFetch([
      jsonResponse(201, createResponseBody()),
    ]);
    const { dependencies, events } = runDependencies(fetchImpl);

    await runMigrationRehearsal(rehearsalContext(), dependencies);

    expect(requests).toEqual([
      {
        url: `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches`,
        method: "POST",
        authorization: `Bearer ${API_KEY}`,
        body: {
          branch: {
            parent_id: PRODUCTION_BRANCH_ID,
            name: "rehearsal-4242",
            expires_at: "2026-08-21T13:00:00.000Z",
          },
          endpoints: [{ type: "read_write" }],
        },
      },
    ]);
    // The id is persisted before the endpoint is touched, so a failed
    // migration still leaves cleanup something exact to delete.
    expect(events).toEqual([
      `save:${CHILD_BRANCH_ID}`,
      `migrate:${CONNECTION_URI}`,
    ]);
  });

  it("never logs the API key or the connection URI", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(201, createResponseBody())]);
    const { dependencies, logs } = runDependencies(fetchImpl);

    await runMigrationRehearsal(rehearsalContext(), dependencies);

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(API_KEY);
      expect(line).not.toContain(CONNECTION_URI);
      expect(line).not.toContain("fake-branch-password");
    }
  });

  it("waits for an initializing branch to become ready before migrating", async () => {
    const { fetchImpl, requests } = fakeFetch([
      jsonResponse(201, createResponseBody({ currentState: "init" })),
      jsonResponse(200, branchReadBody("init")),
      jsonResponse(200, branchReadBody("ready")),
    ]);
    const { dependencies } = runDependencies(fetchImpl);

    await runMigrationRehearsal(rehearsalContext(), dependencies);

    expect(dependencies.sleep).toHaveBeenCalledTimes(2);
    expect(requests.slice(1).map((request) => request.method)).toEqual([
      "GET",
      "GET",
    ]);
    expect(requests[1]?.url).toBe(
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${CHILD_BRANCH_ID}`,
    );
    expect(dependencies.migrate).toHaveBeenCalledWith(CONNECTION_URI);
  });

  it("fails rather than migrating a branch that never becomes ready", async () => {
    const { fetchImpl } = fakeFetch(
      [
        jsonResponse(201, createResponseBody({ currentState: "init" })),
        jsonResponse(200, branchReadBody("init")),
      ],
      { repeatLast: true },
    );
    const { dependencies } = runDependencies(fetchImpl);

    await expect(
      runMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(/did not become ready/u);
    expect(dependencies.migrate).not.toHaveBeenCalled();
  });

  it("fails on a create response with an error status", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(500, {})]);
    const { dependencies } = runDependencies(fetchImpl);

    await expect(
      runMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(/create returned status 500/u);
    expect(dependencies.saveBranchId).not.toHaveBeenCalled();
  });

  const impostorBranches: [string, CreateBodyOverrides, RegExp][] = [
    [
      "the production branch itself",
      { id: PRODUCTION_BRANCH_ID },
      /production branch id itself/u,
    ],
    [
      "a child of some other parent",
      { parentId: "br-some-other-branch" },
      /not the pinned NEON_PRODUCTION_BRANCH_ID/u,
    ],
    ["a default branch", { isDefault: true }, /never the default/u],
    [
      "a branch with no connection URI",
      { connectionUri: undefined },
      /no connection URI/u,
    ],
  ];

  for (const [name, overrides, expected] of impostorBranches) {
    it(`refuses to touch ${name}`, async () => {
      const { fetchImpl } = fakeFetch([
        jsonResponse(201, createResponseBody(overrides)),
      ]);
      const { dependencies } = runDependencies(fetchImpl);

      await expect(
        runMigrationRehearsal(rehearsalContext(), dependencies),
      ).rejects.toThrow(expected);
      expect(dependencies.migrate).not.toHaveBeenCalled();
    });
  }

  it("records a validated child id even when its endpoint never arrived", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(201, createResponseBody({ connectionUri: undefined })),
    ]);
    const { dependencies } = runDependencies(fetchImpl);

    await expect(
      runMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(/no connection URI/u);
    // A validated child with no usable endpoint is still this job's branch;
    // recording it lets after_script delete it promptly instead of waiting
    // out the TTL.
    expect(dependencies.saveBranchId).toHaveBeenCalledWith(CHILD_BRANCH_ID);
  });

  it("redacts the connection URI out of migration failures", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(201, createResponseBody())]);
    const { dependencies } = runDependencies(fetchImpl);
    vi.mocked(dependencies.migrate).mockRejectedValueOnce(
      new Error(
        `connection to ${CONNECTION_URI} failed: relation is in the way`,
      ),
    );

    await expect(
      runMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(
      /Rehearsal migration failed.*\[redacted\] failed: relation is in the way/u,
    );
    expect(dependencies.saveBranchId).toHaveBeenCalledWith(CHILD_BRANCH_ID);
  });
});

describe("cleanupMigrationRehearsal", () => {
  it("refuses outside the gate before any Neon call", async () => {
    const { fetchImpl, requests } = fakeFetch([]);
    const { dependencies } = cleanupDependencies(fetchImpl, CHILD_BRANCH_ID);

    await expect(
      cleanupMigrationRehearsal(
        rehearsalContext({ pipelineSource: "merge_request_event" }),
        dependencies,
      ),
    ).rejects.toThrow(/CI_PIPELINE_SOURCE/u);
    expect(requests).toEqual([]);
  });

  it("does nothing when no branch was recorded", async () => {
    const { fetchImpl, requests } = fakeFetch([]);
    const { dependencies, logs } = cleanupDependencies(fetchImpl, undefined);

    await cleanupMigrationRehearsal(rehearsalContext(), dependencies);

    expect(requests).toEqual([]);
    expect(logs.join("\n")).toContain("nothing to delete");
  });

  it("deletes exactly the recorded branch id", async () => {
    const { fetchImpl, requests } = fakeFetch([jsonResponse(200, {})]);
    const { dependencies, logs, clearBranchId } = cleanupDependencies(
      fetchImpl,
      CHILD_BRANCH_ID,
    );

    await cleanupMigrationRehearsal(rehearsalContext(), dependencies);

    expect(requests).toEqual([
      {
        url: `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${CHILD_BRANCH_ID}`,
        method: "DELETE",
        authorization: `Bearer ${API_KEY}`,
        body: undefined,
      },
    ]);
    expect(clearBranchId).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).toContain(
      `Deleted rehearsal branch ${CHILD_BRANCH_ID}`,
    );
  });

  it("refuses a recorded id that names the production branch", async () => {
    const { fetchImpl, requests } = fakeFetch([]);
    const { dependencies } = cleanupDependencies(
      fetchImpl,
      PRODUCTION_BRANCH_ID,
    );

    await expect(
      cleanupMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(/equals NEON_PRODUCTION_BRANCH_ID/u);
    expect(requests).toEqual([]);
  });

  it("treats an already-absent branch as cleaned up", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(404, {})]);
    const { dependencies, logs, clearBranchId } = cleanupDependencies(
      fetchImpl,
      CHILD_BRANCH_ID,
    );

    await cleanupMigrationRehearsal(rehearsalContext(), dependencies);

    expect(clearBranchId).toHaveBeenCalledTimes(1);
    expect(logs.join("\n")).toContain("already absent");
  });

  it("fails loudly on any other delete error and keeps the id recorded", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(500, {})]);
    const { dependencies, clearBranchId } = cleanupDependencies(
      fetchImpl,
      CHILD_BRANCH_ID,
    );

    await expect(
      cleanupMigrationRehearsal(rehearsalContext(), dependencies),
    ).rejects.toThrow(/delete returned status 500/u);
    expect(clearBranchId).not.toHaveBeenCalled();
  });

  it("never logs the API key", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(200, {})]);
    const { dependencies, logs } = cleanupDependencies(
      fetchImpl,
      CHILD_BRANCH_ID,
    );

    await cleanupMigrationRehearsal(rehearsalContext(), dependencies);

    for (const line of logs) {
      expect(line).not.toContain(API_KEY);
    }
  });
});
