import { describe, expect, it, vi } from "vitest";

import type { PreviewDatabaseContext } from "./preview-database";
import {
  runPreviewMigration,
  type PreviewMigrationDependencies,
} from "./preview-migration";

const API_KEY = "fake-neon-api-key";
const PROJECT_ID = "fake-project-id";
const PRODUCTION_BRANCH_ID = "br-production";
const PREVIEW_BRANCH_ID = "br-preview";
const CONNECTION_URI =
  "postgres://neondb_owner:fake-preview-password@ep-preview.example.neon.tech/neondb";

/** Every signal set the way the main-pipeline preview-migration job sets them. */
function previewContext(
  overrides: Partial<PreviewDatabaseContext> = {},
): PreviewDatabaseContext {
  return {
    gitlabCi: "true",
    pipelineSource: "push",
    commitBranch: "main",
    refProtected: "true",
    neonApiKey: API_KEY,
    neonProjectId: PROJECT_ID,
    neonProductionBranchId: PRODUCTION_BRANCH_ID,
    neonPreviewBranchId: PREVIEW_BRANCH_ID,
    ...overrides,
  };
}

function fakeFetch(factories: (() => Response)[]): {
  fetchImpl: typeof fetch;
  requests: string[];
} {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const factory = factories.shift();
    if (factory === undefined) {
      throw new Error(`Unexpected fetch call to ${String(input)}`);
    }
    requests.push(String(input));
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

interface BranchOverrides {
  id?: string;
  parentId?: string | undefined;
  isDefault?: boolean;
  isProtected?: boolean;
}

function branchBody(overrides: BranchOverrides = {}): unknown {
  const parentId =
    "parentId" in overrides ? overrides.parentId : PRODUCTION_BRANCH_ID;
  return {
    branch: {
      id: overrides.id ?? PREVIEW_BRANCH_ID,
      ...(parentId === undefined ? {} : { parent_id: parentId }),
      default: overrides.isDefault ?? false,
      protected: overrides.isProtected ?? false,
      current_state: "ready",
    },
  };
}

function databasesBody(): unknown {
  return { databases: [{ name: "neondb", owner_name: "neondb_owner" }] };
}

/** The three responses a successful resolution reads, in order. */
function happyPathResponses(): (() => Response)[] {
  return [
    jsonResponse(200, branchBody()),
    jsonResponse(200, databasesBody()),
    jsonResponse(200, { uri: CONNECTION_URI }),
  ];
}

function testDependencies(fetchImpl: typeof fetch): {
  dependencies: PreviewMigrationDependencies;
  logs: string[];
} {
  const logs: string[] = [];
  return {
    dependencies: {
      fetchImpl,
      migrate: vi.fn(async (): Promise<void> => {}),
      log: (message: string): void => {
        logs.push(message);
      },
    },
    logs,
  };
}

describe("runPreviewMigration", () => {
  const gateRefusals: [string, Partial<PreviewDatabaseContext>, RegExp][] = [
    ["outside GitLab CI", { gitlabCi: undefined }, /GITLAB_CI is unset/u],
    [
      "in a merge-request pipeline",
      { pipelineSource: "merge_request_event" },
      /CI_PIPELINE_SOURCE must be "push"/u,
    ],
    [
      "on a non-main branch",
      { commitBranch: "feat/preview-database-migration" },
      /CI_COMMIT_BRANCH must equal "main"/u,
    ],
    [
      "on an unprotected ref",
      { refProtected: "false" },
      /not a protected ref/u,
    ],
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
    [
      "without the pinned preview branch id",
      { neonPreviewBranchId: undefined },
      /NEON_PREVIEW_BRANCH_ID is unset/u,
    ],
    [
      "when the two pinned branch ids are the same branch",
      { neonPreviewBranchId: PRODUCTION_BRANCH_ID },
      /are the same branch/u,
    ],
  ];

  for (const [name, overrides, expected] of gateRefusals) {
    it(`refuses ${name} before any Neon call or migration`, async () => {
      const { fetchImpl, requests } = fakeFetch(happyPathResponses());
      const { dependencies } = testDependencies(fetchImpl);

      await expect(
        runPreviewMigration(previewContext(overrides), dependencies),
      ).rejects.toThrow(expected);
      expect(requests).toEqual([]);
      expect(dependencies.migrate).not.toHaveBeenCalled();
    });
  }

  const branchRefusals: [string, unknown, RegExp][] = [
    [
      "the branch Neon describes is the pinned production branch",
      branchBody({ id: PRODUCTION_BRANCH_ID }),
      /pinned production branch/u,
    ],
    [
      "the branch is the project's default branch",
      branchBody({ isDefault: true }),
      /default branch/u,
    ],
    [
      "the branch is protected in Neon",
      branchBody({ isProtected: true }),
      /marked protected in Neon/u,
    ],
    [
      "the branch has no parent, so it is a root branch",
      branchBody({ parentId: undefined }),
      /has no parent/u,
    ],
    [
      "the response describes no branch at all",
      { branch: { id: "" } },
      /no parseable branch object/u,
    ],
  ];

  for (const [name, body, expected] of branchRefusals) {
    it(`refuses to migrate when ${name}`, async () => {
      const { fetchImpl, requests } = fakeFetch([
        jsonResponse(200, body),
        jsonResponse(200, databasesBody()),
        jsonResponse(200, { uri: CONNECTION_URI }),
      ]);
      const { dependencies } = testDependencies(fetchImpl);

      await expect(
        runPreviewMigration(previewContext(), dependencies),
      ).rejects.toThrow(expected);
      // Refused on the branch read, so no connection string ever existed for
      // the migrator to be handed.
      expect(requests).toHaveLength(1);
      expect(dependencies.migrate).not.toHaveBeenCalled();
    });
  }

  it("refuses to migrate when Neon returns no connection URI", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(200, databasesBody()),
      jsonResponse(200, { uri: "" }),
    ]);
    const { dependencies } = testDependencies(fetchImpl);

    await expect(
      runPreviewMigration(previewContext(), dependencies),
    ).rejects.toThrow(/no URI/u);
    expect(dependencies.migrate).not.toHaveBeenCalled();
  });

  it("migrates exactly the connection string the resolver returned, once", async () => {
    const { fetchImpl, requests } = fakeFetch(happyPathResponses());
    const { dependencies, logs } = testDependencies(fetchImpl);

    await runPreviewMigration(previewContext(), dependencies);

    expect(requests).toEqual([
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${PREVIEW_BRANCH_ID}`,
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${PREVIEW_BRANCH_ID}/databases`,
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/connection_uri?branch_id=${PREVIEW_BRANCH_ID}&database_name=neondb&role_name=neondb_owner`,
    ]);
    expect(dependencies.migrate).toHaveBeenCalledTimes(1);
    expect(dependencies.migrate).toHaveBeenCalledWith(CONNECTION_URI);
    expect(logs.at(-1)).toContain("Success");
  });

  it("logs the branch and host but never the key or the connection string", async () => {
    const { fetchImpl } = fakeFetch(happyPathResponses());
    const { dependencies, logs } = testDependencies(fetchImpl);

    await runPreviewMigration(previewContext(), dependencies);

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(API_KEY);
      expect(line).not.toContain(CONNECTION_URI);
      expect(line).not.toContain("fake-preview-password");
    }
    expect(logs.join("\n")).toContain(PREVIEW_BRANCH_ID);
    expect(logs.join("\n")).toContain("ep-preview.example.neon.tech");
  });

  it("redacts the connection string and the key out of migration failures and names the lever", async () => {
    const { fetchImpl } = fakeFetch(happyPathResponses());
    const { dependencies, logs } = testDependencies(fetchImpl);
    vi.mocked(dependencies.migrate).mockRejectedValueOnce(
      new Error(
        `connection to ${CONNECTION_URI} failed: column already exists (key ${API_KEY})`,
      ),
    );

    const failure = runPreviewMigration(previewContext(), dependencies);

    await expect(failure).rejects.toThrow(
      /Preview migration failed.*\[redacted\] failed: column already exists \(key \[redacted\]\)/u,
    );
    await expect(failure).rejects.toThrow(/README § Delivery/u);
    expect(logs.join("\n")).not.toContain("Success");
  });
});
