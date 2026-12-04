// Prove that every scheduled route exists in the final Vercel Build Output and
// carries an explicit duration budget.
//
// Nitro is the deployment's single server adapter. Route-module `config`
// literals remain useful inputs to workload-policy tests, but Nitro's
// `vercel.functionRules` produce the settings Vercel actually deploys. This
// check therefore reads the final output rather than a framework-private
// intermediate manifest. It derives the scheduled paths from `vercel.json`, so
// adding a cron extends the check automatically.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const OUTPUT_CONFIG_PATH = ".vercel/output/config.json";
const OUTPUT_FUNCTIONS_PATH = ".vercel/output/functions";
const VERCEL_CONFIG_PATH = "vercel.json";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function property(object, key) {
  return isObject(object) && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

/** The final-output route entries that serve an exact scheduled path. */
export function routesForCronPath(routes, cronPath) {
  if (!Array.isArray(routes)) return [];
  return routes.filter(
    (route) =>
      property(route, "src") === cronPath &&
      property(route, "dest") === cronPath,
  );
}

/**
 * Everything wrong with the crons in `vercel.json`, judged against the final
 * deployment artifact. An empty array means every scheduled URL resolves to
 * exactly one function with an explicit positive integer duration.
 */
export function findCronConfigProblems(input) {
  const { crons, outputConfig, functionConfigs } = input;
  const problems = [];

  if (!Array.isArray(crons)) {
    return [`${VERCEL_CONFIG_PATH} must declare a crons array.`];
  }
  if (crons.length === 0) return problems;

  const routes = property(outputConfig, "routes");
  if (!Array.isArray(routes) || routes.length === 0) {
    return [
      `${OUTPUT_CONFIG_PATH} has no routes, so this check would pass without checking anything. Run \`pnpm build\` first; if it did run, the output shape has changed.`,
    ];
  }

  for (const cron of crons) {
    const cronPath = property(cron, "path");
    if (
      typeof cronPath !== "string" ||
      !/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/u.test(cronPath) ||
      cronPath.split("/").includes("..")
    ) {
      problems.push(
        `${VERCEL_CONFIG_PATH} declares a cron with path ${JSON.stringify(cronPath)}; a cron path must be a simple absolute route path.`,
      );
      continue;
    }

    const matches = routesForCronPath(routes, cronPath);
    if (matches.length !== 1) {
      problems.push(
        `${VERCEL_CONFIG_PATH} schedules ${cronPath}, which the final Vercel output serves ${matches.length} time(s); it must resolve to exactly one function.`,
      );
      continue;
    }

    const functionConfig = property(functionConfigs, cronPath);
    if (!isObject(functionConfig)) {
      problems.push(
        `${cronPath} is scheduled but its final Vercel function config is missing.`,
      );
      continue;
    }

    const maxDuration = property(functionConfig, "maxDuration");
    if (
      typeof maxDuration !== "number" ||
      !Number.isInteger(maxDuration) ||
      maxDuration <= 0
    ) {
      problems.push(
        `${cronPath} is scheduled but its final Vercel function carries no explicit positive integer maxDuration. Mirror the route's tested budget in Nitro's vercel.functionRules.`,
      );
    }
  }

  return problems;
}

function readJson(relativePath) {
  const absolute = path.join(repoRoot, relativePath);
  try {
    return JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read ${relativePath}: ${message}`, {
      cause: error,
    });
  }
}

function readFunctionConfigs(crons) {
  const functionConfigs = {};
  if (!Array.isArray(crons)) return functionConfigs;

  for (const cron of crons) {
    const cronPath = property(cron, "path");
    if (typeof cronPath !== "string" || !cronPath.startsWith("/")) continue;

    const relativePath = path.join(
      OUTPUT_FUNCTIONS_PATH,
      `${cronPath.slice(1)}.func`,
      ".vc-config.json",
    );
    const absolutePath = path.resolve(repoRoot, relativePath);
    const functionsRoot = path.resolve(repoRoot, OUTPUT_FUNCTIONS_PATH);
    if (!absolutePath.startsWith(`${functionsRoot}${path.sep}`)) continue;
    if (existsSync(absolutePath)) {
      functionConfigs[cronPath] = readJson(relativePath);
    }
  }

  return functionConfigs;
}

export function runCheck(io) {
  const { writeOut, writeError } = io;
  let problems;
  let crons;
  try {
    crons = property(readJson(VERCEL_CONFIG_PATH), "crons");
    problems = findCronConfigProblems({
      crons,
      outputConfig: readJson(OUTPUT_CONFIG_PATH),
      functionConfigs: readFunctionConfigs(crons),
    });
  } catch (error) {
    writeError(
      `vercel-cron-config: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      writeError(`vercel-cron-config: ${problem}\n`);
    }
    return 1;
  }

  writeOut(
    `Vercel cron config valid: ${crons.length} scheduled route(s) exist in final output with explicit maxDuration.\n`,
  );
  return 0;
}

if (
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  process.exitCode = runCheck({
    writeOut: (text) => process.stdout.write(text),
    writeError: (text) => process.stderr.write(text),
  });
}
