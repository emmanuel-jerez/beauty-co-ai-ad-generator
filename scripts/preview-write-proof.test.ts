import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { property } from "./neon-api";
import {
  assertPreviewWriteLanded,
  buildPreviewWriteProofContext,
  markPreviewWrite,
  PREVIEW_WRITE_MARKER,
  type PreviewWriteProofContext,
  type PreviewWriteProofDependencies,
  type PreviewWriteQueryResult,
  type PreviewWriteStatement,
} from "./preview-write-proof";

const API_KEY = "fake-neon-api-key";
const PROJECT_ID = "fake-project-id";
const PRODUCTION_BRANCH_ID = "br-production";
const PREVIEW_BRANCH_ID = "br-preview";
const SMOKE_EMAIL = "smoke@example.com";
const CONNECTION_URI =
  "postgres://neondb_owner:fake-preview-password@ep-preview.example.neon.tech/neondb";

/** Every signal set the way the two main-pipeline proof jobs set them. */
function proofContext(
  overrides: Partial<PreviewWriteProofContext> = {},
): PreviewWriteProofContext {
  return {
    gitlabCi: "true",
    pipelineSource: "push",
    commitBranch: "main",
    refProtected: "true",
    neonApiKey: API_KEY,
    neonProjectId: PROJECT_ID,
    neonProductionBranchId: PRODUCTION_BRANCH_ID,
    neonPreviewBranchId: PREVIEW_BRANCH_ID,
    smokeUserEmail: SMOKE_EMAIL,
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): () => Response {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
}

/** The three responses a successful resolution reads, in order. */
function happyPathResponses(): (() => Response)[] {
  return [
    jsonResponse(200, {
      branch: {
        id: PREVIEW_BRANCH_ID,
        parent_id: PRODUCTION_BRANCH_ID,
        default: false,
        protected: false,
        current_state: "ready",
      },
    }),
    jsonResponse(200, {
      databases: [{ name: "neondb", owner_name: "neondb_owner" }],
    }),
    jsonResponse(200, { uri: CONNECTION_URI }),
  ];
}

function fakeFetch(factories: (() => Response)[]): typeof fetch {
  return async (input) => {
    const factory = factories.shift();
    if (factory === undefined) {
      throw new Error(`Unexpected fetch call to ${String(input)}`);
    }
    return factory();
  };
}

interface Harness {
  dependencies: PreviewWriteProofDependencies;
  logs: string[];
  statements: { databaseUrl: string; statement: PreviewWriteStatement }[];
}

/**
 * The Neon resolution always succeeds here — `preview-database.test.ts` owns
 * every way it can refuse — so each test below is about the statement this
 * module sends and the answer it accepts.
 */
function harness(
  results: (PreviewWriteQueryResult | Error)[],
  responses: (() => Response)[] = happyPathResponses(),
): Harness {
  const logs: string[] = [];
  const statements: {
    databaseUrl: string;
    statement: PreviewWriteStatement;
  }[] = [];
  return {
    logs,
    statements,
    dependencies: {
      fetchImpl: fakeFetch(responses),
      query: vi.fn(
        async (
          databaseUrl: string,
          statement: PreviewWriteStatement,
        ): Promise<PreviewWriteQueryResult> => {
          statements.push({ databaseUrl, statement });
          const next = results.shift();
          if (next === undefined) {
            throw new Error("Unexpected extra statement");
          }
          if (next instanceof Error) throw next;
          return next;
        },
      ),
      log: (message: string): void => {
        logs.push(message);
      },
    },
  };
}

function updated(rows: unknown[]): PreviewWriteQueryResult {
  return { rowCount: rows.length, rows };
}

describe("the package scripts the two jobs run", () => {
  /**
   * The one link the delivery-pipeline guard cannot pin. It holds both CI
   * command lines by equality, but not what `mark` and `prove` resolve to — and
   * swapping the two script bodies would leave both jobs green while proving
   * nothing: the marker job would read an already-fresh row and pass, and the
   * proof job would stamp one and pass. That is precisely the silent success
   * this pair exists to end, so the mapping is asserted here.
   */
  const packageJson: unknown = JSON.parse(readFileSync("package.json", "utf8"));
  const named = (name: string): unknown =>
    property(property(packageJson, "scripts"), name);

  it("runs the CLI in mark mode for the marker job", () => {
    expect(named("preview:write-marker")).toBe(
      "tsx scripts/preview-write-proof-cli.ts mark",
    );
  });

  it("runs the CLI in prove mode for the proof job", () => {
    expect(named("preview:write-proof")).toBe(
      "tsx scripts/preview-write-proof-cli.ts prove",
    );
  });
});

describe("buildPreviewWriteProofContext", () => {
  it("reads the smoke user's email beside the resolver's own signals", () => {
    const context = buildPreviewWriteProofContext({
      GITLAB_CI: "true",
      CI_PIPELINE_SOURCE: "push",
      CI_COMMIT_BRANCH: "main",
      CI_COMMIT_REF_PROTECTED: "true",
      NEON_API_KEY: API_KEY,
      NEON_PROJECT_ID: PROJECT_ID,
      NEON_PRODUCTION_BRANCH_ID: PRODUCTION_BRANCH_ID,
      NEON_PREVIEW_BRANCH_ID: PREVIEW_BRANCH_ID,
      E2E_CLERK_USER_EMAIL: SMOKE_EMAIL,
    });

    expect(context).toMatchObject({
      commitBranch: "main",
      neonPreviewBranchId: PREVIEW_BRANCH_ID,
      smokeUserEmail: SMOKE_EMAIL,
    });
  });
});

describe("the shared refusals", () => {
  const gateRefusals: [string, Partial<PreviewWriteProofContext>, RegExp][] = [
    ["outside GitLab CI", { gitlabCi: undefined }, /GITLAB_CI is unset/u],
    [
      "in a merge-request pipeline",
      { pipelineSource: "merge_request_event" },
      /CI_PIPELINE_SOURCE must be "push"/u,
    ],
    [
      "on a non-main branch",
      { commitBranch: "feat/preview-write-proof" },
      /CI_COMMIT_BRANCH must equal "main"/u,
    ],
    [
      "on an unprotected ref",
      { refProtected: "false" },
      /is not a protected ref/u,
    ],
    [
      "when both branch ids name the same branch",
      { neonPreviewBranchId: PRODUCTION_BRANCH_ID },
      /the same branch/u,
    ],
    [
      "without the smoke user's email",
      { smokeUserEmail: undefined },
      /E2E_CLERK_USER_EMAIL is unset or empty/u,
    ],
    [
      "with a blank smoke user email",
      { smokeUserEmail: "   " },
      /E2E_CLERK_USER_EMAIL is unset or empty/u,
    ],
  ];

  for (const [name, overrides, expected] of gateRefusals) {
    it(`refuses to mark ${name}, before any Neon call`, async () => {
      const { dependencies } = harness([], []);

      await expect(
        markPreviewWrite(proofContext(overrides), dependencies),
      ).rejects.toThrow(expected);
      expect(dependencies.query).not.toHaveBeenCalled();
    });

    it(`refuses to prove ${name}, before any Neon call`, async () => {
      const { dependencies } = harness([], []);

      await expect(
        assertPreviewWriteLanded(proofContext(overrides), dependencies),
      ).rejects.toThrow(expected);
      expect(dependencies.query).not.toHaveBeenCalled();
    });
  }
});

describe("markPreviewWrite", () => {
  it("stamps exactly the smoke user's row on the resolved branch", async () => {
    const { dependencies, statements, logs } = harness([updated([{}])]);

    await markPreviewWrite(proofContext(), dependencies);

    expect(statements).toHaveLength(1);
    const [only] = statements;
    expect(only?.databaseUrl).toBe(CONNECTION_URI);
    expect(only?.statement.text).toBe(
      "update users set updated_at = $2::timestamptz where email = lower(btrim($1))",
    );
    expect(only?.statement.values).toEqual([SMOKE_EMAIL, PREVIEW_WRITE_MARKER]);
    expect(logs.at(-1)).toContain("Stamped the smoke user's row stale");
  });

  it("succeeds and says so when the branch has no row for the smoke user yet", async () => {
    // The sign-in then takes the "absent" path and inserts one, which the proof
    // reads the same way. A refusal here would redden a first-run pipeline for
    // a state that proves the point just as well.
    const { dependencies, logs } = harness([updated([])]);

    await markPreviewWrite(proofContext(), dependencies);

    expect(logs.at(-1)).toContain("nothing to stamp");
  });

  it("refuses to stamp anything when two rows share the smoke user's email", async () => {
    const { dependencies } = harness([{ rowCount: 2, rows: [] }]);

    await expect(
      markPreviewWrite(proofContext(), dependencies),
    ).rejects.toThrow(/uq_users_email should make impossible/u);
  });

  it("keeps the connection string out of a driver failure", async () => {
    const { dependencies } = harness([
      new Error(`connection to ${CONNECTION_URI} refused`),
    ]);

    await expect(
      markPreviewWrite(proofContext(), dependencies),
    ).rejects.toThrow(/\[redacted\] refused/u);
  });
});

describe("assertPreviewWriteLanded", () => {
  it("passes when the marker was replaced during the smoke", async () => {
    const { dependencies, statements, logs } = harness([
      updated([
        { overwritten: true, updated_at: "2026-08-25 09:14:02.117+00" },
      ]),
    ]);

    await assertPreviewWriteLanded(proofContext(), dependencies);

    expect(statements[0]?.statement.text).toBe(
      "select (updated_at > $2::timestamptz) as overwritten, updated_at::text as updated_at from users where email = lower(btrim($1))",
    );
    expect(statements[0]?.statement.values).toEqual([
      SMOKE_EMAIL,
      PREVIEW_WRITE_MARKER,
    ]);
    expect(logs.at(-1)).toContain("2026-08-25 09:14:02.117+00");
  });

  it("fails when the row is there but still carries the marker", async () => {
    // The case the whole check exists for: the `preview` branch is long-lived,
    // so a row an earlier pipeline left behind would satisfy any check that
    // only asked whether the smoke user exists.
    const { dependencies } = harness([
      updated([{ overwritten: false, updated_at: "2000-01-01 00:00:00+00" }]),
    ]);

    await expect(
      assertPreviewWriteLanded(proofContext(), dependencies),
    ).rejects.toThrow(/marker preview-write-marker stamped is still there/u);
  });

  it("names the Vercel row and the innocent cause when it fails", async () => {
    const { dependencies } = harness([
      updated([{ overwritten: false, updated_at: "2000-01-01 00:00:00+00" }]),
    ]);

    await expect(
      assertPreviewWriteLanded(proofContext(), dependencies),
    ).rejects.toThrow(/Preview-scoped DATABASE_URL row/u);
  });

  it("fails when the sign-in left no row on the resolved branch at all", async () => {
    const { dependencies } = harness([updated([])]);

    await expect(
      assertPreviewWriteLanded(proofContext(), dependencies),
    ).rejects.toThrow(/no users row for the smoke user on that branch at all/u);
  });

  it("refuses to conclude anything from a row it cannot read", async () => {
    const { dependencies } = harness([
      updated([{ overwritten: "yes", updated_at: 17 }]),
    ]);

    await expect(
      assertPreviewWriteLanded(proofContext(), dependencies),
    ).rejects.toThrow(/neither confirm nor deny/u);
  });

  it("keeps the connection string out of a driver failure", async () => {
    const { dependencies } = harness([
      new Error(`connection to ${CONNECTION_URI} refused`),
    ]);

    await expect(
      assertPreviewWriteLanded(proofContext(), dependencies),
    ).rejects.toThrow(/\[redacted\] refused/u);
  });
});
