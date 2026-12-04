import { describe, expect, it } from "vitest";

import {
  DB_TEST_RUN_BEGIN_SQL,
  DB_TEST_RUN_IDLE_TIMEOUT_SQL,
  DB_TEST_RUN_LOCK_SQL,
  DB_TEST_RUN_ROLLBACK_SQL,
  type DbTestRunLockClient,
  withDbTestRunLock,
} from "./db-test-run-lock";

function recordingClient(input: {
  readonly steps: string[];
  readonly failingStatement?: string;
}): DbTestRunLockClient {
  return {
    async query(statement: string): Promise<unknown> {
      input.steps.push(`query:${statement}`);
      if (statement === input.failingStatement) {
        throw new Error("query failed");
      }
      return undefined;
    },
    release(destroy?: Error | boolean): void {
      input.steps.push(`release:${String(destroy)}`);
    },
  };
}

describe("database-test run lock", () => {
  it("holds the database-scoped lock before the suite runs", async () => {
    const steps: string[] = [];

    const result = await withDbTestRunLock(recordingClient({ steps }), () => {
      steps.push("run");
      return Promise.resolve("complete");
    });

    expect(result).toBe("complete");
    expect(steps).toEqual([
      `query:${DB_TEST_RUN_BEGIN_SQL}`,
      `query:${DB_TEST_RUN_IDLE_TIMEOUT_SQL}`,
      `query:${DB_TEST_RUN_LOCK_SQL}`,
      "run",
      `query:${DB_TEST_RUN_ROLLBACK_SQL}`,
      "release:true",
    ]);
  });

  it("destroys the lock session after a suite failure", async () => {
    const steps: string[] = [];

    await expect(
      withDbTestRunLock(recordingClient({ steps }), () => {
        steps.push("run");
        return Promise.reject(new Error("suite failed"));
      }),
    ).rejects.toThrow("suite failed");

    expect(steps).toEqual([
      `query:${DB_TEST_RUN_BEGIN_SQL}`,
      `query:${DB_TEST_RUN_IDLE_TIMEOUT_SQL}`,
      `query:${DB_TEST_RUN_LOCK_SQL}`,
      "run",
      `query:${DB_TEST_RUN_ROLLBACK_SQL}`,
      "release:true",
    ]);
  });

  it("does not start the suite when the lock cannot be acquired", async () => {
    const steps: string[] = [];

    await expect(
      withDbTestRunLock(
        recordingClient({
          steps,
          failingStatement: DB_TEST_RUN_LOCK_SQL,
        }),
        () => {
          steps.push("run");
          return Promise.resolve();
        },
      ),
    ).rejects.toThrow("query failed");

    expect(steps).toEqual([
      `query:${DB_TEST_RUN_BEGIN_SQL}`,
      `query:${DB_TEST_RUN_IDLE_TIMEOUT_SQL}`,
      `query:${DB_TEST_RUN_LOCK_SQL}`,
      `query:${DB_TEST_RUN_ROLLBACK_SQL}`,
      "release:true",
    ]);
  });
});
