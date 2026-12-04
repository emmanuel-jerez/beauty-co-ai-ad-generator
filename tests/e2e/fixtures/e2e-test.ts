import { expect, test as base } from "@playwright/test";

interface E2eWorkerFixtures {
  e2eRunId: string;
}

/**
 * Worker-scoped fixtures for the e2e suite. `e2eRunId` gives every worker a
 * collision-free identifier to embed in anything it creates, so parallel
 * workers never mistake each other's data for their own. A database fixture
 * (seed base lookups, clean up before and after the worker, `e2e_`-prefixed
 * rows per rules/db.md) joins here with the first spec that seeds data; the
 * smoke creates none.
 */
export const test = base.extend<object, E2eWorkerFixtures>({
  e2eRunId: [
    async ({ browserName }, run, workerInfo): Promise<void> => {
      const runId = `w${workerInfo.workerIndex}_${browserName}_${process.pid.toString(36)}_${Date.now().toString(36)}`;
      await run(runId);
    },
    { scope: "worker" },
  ],
});

export { expect };
