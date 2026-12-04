import { describe, expect, it } from "vitest";

import {
  assertPreviewDatabaseAllowed,
  buildPreviewDatabaseContext,
  redactPreviewDatabaseSecrets,
  resolvePreviewDatabaseUrl,
  type PreviewDatabaseContext,
} from "./preview-database";

const API_KEY = "fake-neon-api-key";
const PROJECT_ID = "fake-project-id";
const PRODUCTION_BRANCH_ID = "br-production";
const PREVIEW_BRANCH_ID = "br-preview";
const CONNECTION_URI =
  "postgres://neondb_owner:fake-preview-password@ep-preview.example.neon.tech/neondb";

/** Every signal set the way the main-pipeline deploy-preview job sets them. */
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

interface RecordedRequest {
  url: string;
  method: string;
  authorization: string | null;
}

function fakeFetch(factories: (() => Response)[]): {
  fetchImpl: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const factory = factories.shift();
    if (factory === undefined) {
      throw new Error(`Unexpected fetch call to ${String(input)}`);
    }
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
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

function databasesBody(
  databases: { name: string; owner_name: string }[] = [
    { name: "neondb", owner_name: "neondb_owner" },
  ],
): unknown {
  return { databases };
}

/** The three responses a successful resolution reads, in order. */
function happyPathResponses(): (() => Response)[] {
  return [
    jsonResponse(200, branchBody()),
    jsonResponse(200, databasesBody()),
    jsonResponse(200, { uri: CONNECTION_URI }),
  ];
}

function collectingLog(): { log: (message: string) => void; logs: string[] } {
  const logs: string[] = [];
  return {
    log: (message: string): void => {
      logs.push(message);
    },
    logs,
  };
}

describe("buildPreviewDatabaseContext", () => {
  it("reads every gate signal and Neon coordinate from the environment", () => {
    expect(
      buildPreviewDatabaseContext({
        GITLAB_CI: "true",
        CI_PIPELINE_SOURCE: "push",
        CI_COMMIT_BRANCH: "main",
        CI_COMMIT_REF_PROTECTED: "true",
        NEON_API_KEY: API_KEY,
        NEON_PROJECT_ID: PROJECT_ID,
        NEON_PRODUCTION_BRANCH_ID: PRODUCTION_BRANCH_ID,
        NEON_PREVIEW_BRANCH_ID: PREVIEW_BRANCH_ID,
      }),
    ).toEqual(previewContext());
  });
});

describe("assertPreviewDatabaseAllowed", () => {
  const refusals: [string, Partial<PreviewDatabaseContext>, RegExp][] = [
    ["outside GitLab CI", { gitlabCi: undefined }, /GITLAB_CI is unset/u],
    [
      "in a merge-request pipeline",
      { pipelineSource: "merge_request_event" },
      /CI_PIPELINE_SOURCE must be "push"/u,
    ],
    [
      "on a non-main branch",
      { commitBranch: "feat/preview-deployment-database" },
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

  for (const [name, overrides, expected] of refusals) {
    it(`refuses ${name}`, () => {
      expect(() =>
        assertPreviewDatabaseAllowed(previewContext(overrides)),
      ).toThrow(expected);
    });
  }

  it("accepts the main-pipeline deploy job's signals", () => {
    expect(() => assertPreviewDatabaseAllowed(previewContext())).not.toThrow();
  });
});

describe("resolvePreviewDatabaseUrl", () => {
  it("refuses before any Neon call when the gate fails", async () => {
    const { fetchImpl, requests } = fakeFetch(happyPathResponses());
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext({ gitlabCi: undefined }), {
        fetchImpl,
        log,
      }),
    ).rejects.toThrow(/GITLAB_CI is unset/u);
    expect(requests).toEqual([]);
  });

  it("returns the pinned preview branch's connection string", async () => {
    const { fetchImpl, requests } = fakeFetch(happyPathResponses());
    const { log, logs } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).resolves.toBe(CONNECTION_URI);

    expect(requests.map((request) => request.url)).toEqual([
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${PREVIEW_BRANCH_ID}`,
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/branches/${PREVIEW_BRANCH_ID}/databases`,
      `https://console.neon.tech/api/v2/projects/${PROJECT_ID}/connection_uri?branch_id=${PREVIEW_BRANCH_ID}&database_name=neondb&role_name=neondb_owner`,
    ]);
    for (const request of requests) {
      expect(request.method).toBe("GET");
      expect(request.authorization).toBe(`Bearer ${API_KEY}`);
    }
    expect(logs.join("\n")).toContain("ep-preview.example.neon.tech");
  });

  it("logs the branch and host but never the key or the connection string", async () => {
    const { fetchImpl } = fakeFetch(happyPathResponses());
    const { log, logs } = collectingLog();

    await resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log });

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).not.toContain(API_KEY);
      expect(line).not.toContain(CONNECTION_URI);
      expect(line).not.toContain("fake-preview-password");
    }
    expect(logs.join("\n")).toContain(PREVIEW_BRANCH_ID);
  });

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
    it(`refuses when ${name}`, async () => {
      const { fetchImpl, requests } = fakeFetch([
        jsonResponse(200, body),
        jsonResponse(200, databasesBody()),
        jsonResponse(200, { uri: CONNECTION_URI }),
      ]);
      const { log } = collectingLog();

      await expect(
        resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
      ).rejects.toThrow(expected);
      // Refused on the branch read, so the connection string was never fetched.
      expect(requests).toHaveLength(1);
    });
  }

  it("refuses when the branch read fails", async () => {
    const { fetchImpl } = fakeFetch([jsonResponse(500, {})]);
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).rejects.toThrow(/branch read returned status 500/u);
  });

  it("refuses to guess when the branch carries more than one database", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(
        200,
        databasesBody([
          { name: "neondb", owner_name: "neondb_owner" },
          { name: "other", owner_name: "neondb_owner" },
        ]),
      ),
    ]);
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).rejects.toThrow(/found 2 of 2/u);
  });

  it("refuses when the branch carries no readable database", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(200, databasesBody([])),
    ]);
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).rejects.toThrow(/found 0 of 0/u);
  });

  it("refuses when an entry it could not read hides beside a readable one", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(200, {
        databases: [
          { name: "neondb", owner_name: "neondb_owner" },
          { name: "other" },
        ],
      }),
    ]);
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).rejects.toThrow(/found 1 of 2/u);
  });

  it("refuses when Neon returns no connection URI", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(200, databasesBody()),
      jsonResponse(200, { uri: "" }),
    ]);
    const { log } = collectingLog();

    await expect(
      resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log }),
    ).rejects.toThrow(/no URI/u);
  });

  it("names the host as unparseable rather than quoting a URI it cannot read", async () => {
    const { fetchImpl } = fakeFetch([
      jsonResponse(200, branchBody()),
      jsonResponse(200, databasesBody()),
      jsonResponse(200, { uri: "not-a-connection-string" }),
    ]);
    const { log, logs } = collectingLog();

    await resolvePreviewDatabaseUrl(previewContext(), { fetchImpl, log });

    expect(logs.join("\n")).toContain("host unparseable");
    expect(logs.join("\n")).not.toContain("not-a-connection-string");
  });
});

describe("redactPreviewDatabaseSecrets", () => {
  it("removes both the key and the resolved connection string", () => {
    expect(
      redactPreviewDatabaseSecrets(
        `${API_KEY} and ${CONNECTION_URI}`,
        previewContext(),
        CONNECTION_URI,
      ),
    ).toBe("[redacted] and [redacted]");
  });

  it("still removes the key when no URL was resolved", () => {
    expect(
      redactPreviewDatabaseSecrets(
        `failed using ${API_KEY}`,
        previewContext(),
        undefined,
      ),
    ).toBe("failed using [redacted]");
  });
});
