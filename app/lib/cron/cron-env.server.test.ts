import { inspect } from "node:util";

import * as ConfigProvider from "effect/ConfigProvider";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import {
  CRON_SECRET_MIN_LENGTH,
  parseCronSecret,
  readCronSecret,
} from "./cron-env.server";

const VALID = "x".repeat(CRON_SECRET_MIN_LENGTH);

describe("parseCronSecret", () => {
  it("returns the secret when one is configured", () => {
    const secret = parseCronSecret({ CRON_SECRET: VALID });

    expect(secret).not.toBeUndefined();
    expect(secret === undefined ? "" : Redacted.value(secret)).toBe(VALID);
  });

  it("reports an absent secret as absent rather than failing", () => {
    // Absent means "no cron configured yet", which the route turns into a
    // fail-closed 401. Throwing here would turn it into a 500 instead and hide
    // which of the two it was.
    expect(parseCronSecret({})).toBeUndefined();
    expect(parseCronSecret({ CRON_SECRET: "" })).toBeUndefined();
  });

  it("fails loudly on a placeholder someone pasted in", () => {
    expect(() => parseCronSecret({ CRON_SECRET: "changeme" })).toThrow(
      /at least/u,
    );
  });

  it("fails on a value with copy-paste whitespace", () => {
    expect(() => parseCronSecret({ CRON_SECRET: `${VALID}\n` })).toThrow(
      /whitespace/u,
    );
  });

  it("never echoes the value it rejected", () => {
    const secret = `${VALID}-with-a-newline\n`;
    let message = "";
    try {
      parseCronSecret({ CRON_SECRET: secret });
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).not.toContain(VALID);
    expect(message).toContain("docs/secrets.md");
  });

  it("renders as nothing however the loaded secret is printed", () => {
    // It reaches `cron-auth.server.ts` through two route modules, and the only
    // thing that may turn it back into bytes is the comparison there.
    const secret = parseCronSecret({ CRON_SECRET: VALID });

    expect(String(secret)).toBe("<redacted>");
    expect(inspect({ secret })).not.toContain(VALID);
  });
});

describe("readCronSecret", () => {
  it("reads from a supplied provider rather than the process environment", () => {
    const secret = readCronSecret(
      ConfigProvider.fromJson({ CRON_SECRET: VALID }),
    );

    expect(secret === undefined ? "" : Redacted.value(secret)).toBe(VALID);
  });
});

describe("getCronSecret", () => {
  it("validates once and caches, so a route pays for it on first ask only", async () => {
    // Re-imported per test file, so the module-level cache starts empty here.
    const previous: string | undefined = process.env["CRON_SECRET"];
    process.env["CRON_SECRET"] = VALID;
    try {
      const { getCronSecret } = await import("./cron-env.server");

      const first = getCronSecret();
      expect(first === undefined ? "" : Redacted.value(first)).toBe(VALID);
      // Changing the variable afterwards must not change the answer: the value
      // is read once per process, like every other environment singleton here.
      process.env["CRON_SECRET"] = "";
      expect(getCronSecret()).toBe(first);
    } finally {
      if (previous === undefined) {
        delete process.env["CRON_SECRET"];
      } else {
        process.env["CRON_SECRET"] = previous;
      }
    }
  });
});
