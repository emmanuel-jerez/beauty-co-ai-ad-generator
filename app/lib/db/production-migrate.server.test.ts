import { describe, expect, it, vi } from "vitest";

import {
  assertProductionMigrationAllowed,
  buildProductionMigrateContext,
  runProductionMigration,
  type ProductionMigrateContext,
} from "./production-migrate.server";

const PROD_HOST = "prod-pooler.example.aws.neon.tech";
const PROD_URL = `postgres://user:password@${PROD_HOST}/database?sslmode=require`;

/** Every signal set the way the manual job on protected `main` sets them. */
function gateContext(
  overrides: Partial<ProductionMigrateContext> = {},
): ProductionMigrateContext {
  return {
    databaseUrl: PROD_URL,
    expectedDatabaseHost: PROD_HOST,
    gitlabCi: "true",
    pipelineSource: "push",
    commitBranch: "main",
    refProtected: "true",
    jobManual: "true",
    ...overrides,
  };
}

describe("buildProductionMigrateContext", () => {
  it("reads exactly the gate's variables out of a process environment", () => {
    expect(
      buildProductionMigrateContext({
        DATABASE_URL: PROD_URL,
        PRODUCTION_DATABASE_HOST: PROD_HOST,
        GITLAB_CI: "true",
        CI_PIPELINE_SOURCE: "push",
        CI_COMMIT_BRANCH: "main",
        CI_COMMIT_REF_PROTECTED: "true",
        CI_JOB_MANUAL: "true",
        UNRELATED: "ignored",
      }),
    ).toEqual(gateContext());
  });

  it("carries absences through as undefined rather than inventing values", () => {
    expect(buildProductionMigrateContext({})).toEqual({
      databaseUrl: undefined,
      expectedDatabaseHost: undefined,
      gitlabCi: undefined,
      pipelineSource: undefined,
      commitBranch: undefined,
      refProtected: undefined,
      jobManual: undefined,
    });
  });
});

describe("assertProductionMigrationAllowed", () => {
  it("passes when every signal agrees", () => {
    expect(() => assertProductionMigrationAllowed(gateContext())).not.toThrow();
  });

  it("refuses to run outside GitLab CI, even with everything else set", () => {
    expect(() =>
      assertProductionMigrationAllowed(gateContext({ gitlabCi: undefined })),
    ).toThrow(/not running inside GitLab CI/);
  });

  it("refuses a local shell that copied the variables but not the CI", () => {
    // The deliberate-red-run check: `pnpm db:migrate:prod` from a developer or
    // agent machine must refuse before it reads anything else.
    expect(() =>
      assertProductionMigrationAllowed(
        buildProductionMigrateContext({ DATABASE_URL: PROD_URL }),
      ),
    ).toThrow(/not running inside GitLab CI/);
  });

  it("refuses a merge-request pipeline", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ pipelineSource: "merge_request_event" }),
      ),
    ).toThrow(/CI_PIPELINE_SOURCE must be "push"/);
  });

  it("refuses a scheduled pipeline", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ pipelineSource: "schedule" }),
      ),
    ).toThrow(/CI_PIPELINE_SOURCE must be "push"/);
  });

  it("refuses any branch that is not main", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ commitBranch: "feat/example" }),
      ),
    ).toThrow(/CI_COMMIT_BRANCH must equal "main"/);
  });

  it("refuses a main that GitLab does not report as protected", () => {
    expect(() =>
      assertProductionMigrationAllowed(gateContext({ refProtected: "false" })),
    ).toThrow(/not a protected ref/);
  });

  it("refuses a job nobody started by hand", () => {
    expect(() =>
      assertProductionMigrationAllowed(gateContext({ jobManual: undefined })),
    ).toThrow(/CI_JOB_MANUAL/);
  });

  it("refuses when the operator has not named the production host", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ expectedDatabaseHost: undefined }),
      ),
    ).toThrow(/PRODUCTION_DATABASE_HOST is unset or empty/);
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ expectedDatabaseHost: "   " }),
      ),
    ).toThrow(/PRODUCTION_DATABASE_HOST is unset or empty/);
  });

  it("refuses a DATABASE_URL pointing anywhere but the named host", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({
          databaseUrl:
            "postgres://user:password@other-branch.example.aws.neon.tech/database",
        }),
      ),
    ).toThrow(/points at host "other-branch\.example\.aws\.neon\.tech"/);
  });

  it("refuses an empty DATABASE_URL", () => {
    expect(() =>
      assertProductionMigrationAllowed(gateContext({ databaseUrl: "" })),
    ).toThrow(/DATABASE_URL is unset or empty/);
  });

  it("refuses a DATABASE_URL that is not a URL, without echoing it", () => {
    expect(() =>
      assertProductionMigrationAllowed(
        gateContext({ databaseUrl: "not a connection string" }),
      ),
    ).toThrow(/not a parseable URL/);
  });
});

describe("runProductionMigration", () => {
  it("migrates only after the gate passes", async () => {
    const migrate = vi.fn(async () => {});
    const log = vi.fn();

    await runProductionMigration(gateContext(), { migrate, log });

    expect(migrate).toHaveBeenCalledWith(PROD_URL);
    expect(log).toHaveBeenCalledWith(
      "[db-migrate-prod] Production migration completed.",
    );
  });

  it("never calls migrate when the gate refuses", async () => {
    const migrate = vi.fn(async (_databaseUrl: string) => {});

    await expect(
      runProductionMigration(gateContext({ gitlabCi: undefined }), {
        migrate,
        log: vi.fn(),
      }),
    ).rejects.toThrow(/not running inside GitLab CI/);

    expect(migrate).not.toHaveBeenCalled();
  });

  it("surfaces a migration failure as its own error", async () => {
    await expect(
      runProductionMigration(gateContext(), {
        migrate: vi.fn(async (_databaseUrl: string) => {
          throw new Error("node-postgres migration failed.");
        }),
        log: vi.fn(),
      }),
    ).rejects.toThrow(/node-postgres migration failed/);
  });
});
