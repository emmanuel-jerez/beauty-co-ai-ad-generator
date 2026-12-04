import assert from "node:assert/strict";
import test from "node:test";

import {
  findCronConfigProblems,
  routesForCronPath,
} from "./check-vercel-cron-config.mjs";

const CRON_PATH = "/api/cron/outbox-dispatch";
const CRONS = [{ path: CRON_PATH, schedule: "*/15 * * * *" }];

function outputConfig(routes = [{ src: CRON_PATH, dest: CRON_PATH }]) {
  return { version: 3, routes };
}

function input(overrides = {}) {
  return {
    crons: CRONS,
    outputConfig: outputConfig(),
    functionConfigs: { [CRON_PATH]: { maxDuration: 300 } },
    ...overrides,
  };
}

test("accepts a cron present in final output with an explicit duration", () => {
  assert.deepEqual(findCronConfigProblems(input()), []);
});

test("accepts a repository with no crons", () => {
  assert.deepEqual(
    findCronConfigProblems(
      input({ crons: [], outputConfig: { routes: undefined } }),
    ),
    [],
  );
});

test("rejects a crons value that is not an array", () => {
  const problems = findCronConfigProblems(input({ crons: undefined }));

  assert.equal(problems.length, 1);
  assert.match(problems[0], /crons array/u);
});

test("refuses to pass against final output with no routes", () => {
  const problems = findCronConfigProblems(
    input({ outputConfig: { routes: [] } }),
  );

  assert.equal(problems.length, 1);
  assert.match(problems[0], /without checking anything/u);
});

test("rejects a scheduled path the final output does not serve", () => {
  const problems = findCronConfigProblems(
    input({
      outputConfig: outputConfig([
        { src: "/api/cron/different", dest: "/api/cron/different" },
      ]),
    }),
  );

  assert.equal(problems.length, 1);
  assert.match(problems[0], /exactly one function/u);
});

test("rejects an ambiguous scheduled path", () => {
  const route = { src: CRON_PATH, dest: CRON_PATH };
  const problems = findCronConfigProblems(
    input({ outputConfig: outputConfig([route, route]) }),
  );

  assert.equal(problems.length, 1);
  assert.match(problems[0], /2 time/u);
});

test("rejects a cron path that is not a simple absolute path", () => {
  const problems = findCronConfigProblems(
    input({ crons: [{ path: "/api/../escape" }] }),
  );

  assert.match(problems[0], /simple absolute route path/u);
});

test("rejects a scheduled route whose function config is missing", () => {
  const problems = findCronConfigProblems(input({ functionConfigs: {} }));

  assert.equal(problems.length, 1);
  assert.match(problems[0], /function config is missing/u);
});

test("rejects malformed function-config input without throwing", () => {
  const problems = findCronConfigProblems(
    input({ functionConfigs: undefined }),
  );

  assert.equal(problems.length, 1);
  assert.match(problems[0], /function config is missing/u);
});

test("rejects a scheduled function with no explicit duration", () => {
  const problems = findCronConfigProblems(
    input({ functionConfigs: { [CRON_PATH]: { runtime: "nodejs24.x" } } }),
  );

  assert.equal(problems.length, 1);
  assert.match(problems[0], /explicit positive integer maxDuration/u);
});

test("routesForCronPath requires an exact source and destination", () => {
  assert.deepEqual(
    routesForCronPath(
      [
        { src: CRON_PATH, dest: CRON_PATH },
        { src: CRON_PATH, dest: "/__server" },
      ],
      CRON_PATH,
    ),
    [{ src: CRON_PATH, dest: CRON_PATH }],
  );
});
