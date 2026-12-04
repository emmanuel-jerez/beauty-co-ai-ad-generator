import { config as loadDotenv } from "dotenv";
import * as Config from "effect/Config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readConfig } from "./config-source.server";
import { optionalString } from "./config-variable.server";

/**
 * The load order, asserted rather than assumed.
 *
 * `.env` hydration used to be a module-scope statement in `env.server.ts`, so
 * every other configuration reader — Clerk's keys, the cron secret, the Blob
 * store's credentials — saw a hydrated environment only in a process that had
 * imported that file for some unrelated reason. Nothing enforced it and nothing
 * failed loudly when it stopped being true: a variable present in `.env` simply
 * read as absent. These tests pin the replacement, which is that the load
 * happens inside the one function that reads `process.env`.
 *
 * dotenv is mocked here so the assertions are about ordering and repetition
 * rather than about whatever `.env` this machine happens to have.
 */

vi.mock("dotenv", () => ({
  config: vi.fn(() => {
    process.env["DOTENV_ORDER_PROBE"] = "hydrated";
    return { parsed: {} };
  }),
}));

const PROBE: Config.Config<string | undefined> = optionalString({
  name: "DOTENV_ORDER_PROBE",
  requirements: [],
  emptyValue: "absent",
});

function failure(issues: string): string {
  return `Invalid test environment — ${issues}.`;
}

beforeEach(async () => {
  delete process.env["DOTENV_ORDER_PROBE"];
  vi.mocked(loadDotenv).mockClear();
  // The "load once" flag is module state, so each test needs its own module.
  vi.resetModules();
});

afterEach(() => {
  delete process.env["DOTENV_ORDER_PROBE"];
  vi.resetModules();
});

describe("ensureDotenvLoaded", () => {
  it("reads the single local env file, quietly", async () => {
    const fresh = await import("./dotenv.server");

    fresh.ensureDotenvLoaded();

    expect(loadDotenv).toHaveBeenCalledWith({ path: [".env"], quiet: true });
  });

  it("loads once however many readers ask", async () => {
    // A request-scoped reader asks on every request, and dotenv reads the file
    // synchronously.
    const fresh = await import("./dotenv.server");

    fresh.ensureDotenvLoaded();
    fresh.ensureDotenvLoaded();
    fresh.ensureDotenvLoaded();

    expect(loadDotenv).toHaveBeenCalledTimes(1);
  });
});

describe("processConfigProvider", () => {
  it("hydrates .env before it snapshots the environment", async () => {
    // The provider copies `process.env` when it is built, so a variable that
    // only `.env` supplies proves the load ran first rather than after.
    const fresh = await import("./config-source.server");

    expect(
      readConfig(PROBE, { provider: fresh.processConfigProvider(), failure }),
    ).toBe("hydrated");
  });

  it("is the load order for a reader that never imports env.server", async () => {
    // The point of the change. `cron-env`, `clerk-env`, and `storage-env` all
    // read through this function and import nothing that hydrates `.env`, so a
    // process holding only one of them still sees the file.
    const cronEnv = await import("~/lib/cron/cron-env.server");

    cronEnv.getCronSecret();

    expect(loadDotenv).toHaveBeenCalled();
  });
});
