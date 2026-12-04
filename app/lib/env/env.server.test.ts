import { inspect } from "node:util";

import * as ConfigProvider from "effect/ConfigProvider";
import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vitest";

import { getServerEnv, parseServerEnv, readServerEnv } from "./env.server";

/**
 * Unit tests for the server env parser. These cover the public failure
 * contract that downstream consumers (the dev server, the database client,
 * tooling) rely on. Keep these in sync if the config or error message
 * changes.
 *
 * The connection URL below is a shape fixture, not a database: nothing in
 * this file connects to anything, and the parser's job is to judge the string
 * it was handed.
 */
const VALID_DATABASE_URL = "postgresql://user:pw@db.example.test/neondb";
const VALID_SENTRY_DSN = "https://key@o0.ingest.us.sentry.io/1";

describe("parseServerEnv", () => {
  it("accepts an env with only the required variables set", () => {
    const env = parseServerEnv({ DATABASE_URL: VALID_DATABASE_URL });

    expect(Redacted.value(env.DATABASE_URL)).toBe(VALID_DATABASE_URL);
    expect(env.SENTRY_DSN).toBeUndefined();
  });

  it("accepts both postgres:// and postgresql:// connection URLs", () => {
    for (const url of [
      "postgres://user:pw@db.example.test/neondb",
      VALID_DATABASE_URL,
    ]) {
      expect(
        Redacted.value(parseServerEnv({ DATABASE_URL: url }).DATABASE_URL),
      ).toBe(url);
    }
  });

  it("rejects a DATABASE_URL for some other protocol", () => {
    expect(() =>
      parseServerEnv({ DATABASE_URL: "https://db.example.test/neondb" }),
    ).toThrowError(/DATABASE_URL: must be a postgres/u);
  });

  it("rejects a DATABASE_URL that is not a URL at all", () => {
    expect(() => parseServerEnv({ DATABASE_URL: "not-a-url" })).toThrowError(
      /DATABASE_URL/u,
    );
  });

  it("treats an empty DATABASE_URL as unset rather than malformed", () => {
    // Both are the same operator mistake, and "is not set" is the one that
    // names the fix. The message still has to carry the expected shape.
    expect(() => parseServerEnv({ DATABASE_URL: "" })).toThrowError(
      /DATABASE_URL: is not set; must be a postgres/u,
    );
  });

  it("accepts a well-formed SENTRY_DSN", () => {
    const env = parseServerEnv({
      DATABASE_URL: VALID_DATABASE_URL,
      SENTRY_DSN: VALID_SENTRY_DSN,
    });

    expect(env.SENTRY_DSN).toBe(VALID_SENTRY_DSN);
  });

  it("rejects a malformed SENTRY_DSN", () => {
    expect(() =>
      parseServerEnv({
        DATABASE_URL: VALID_DATABASE_URL,
        SENTRY_DSN: "not-a-url",
      }),
    ).toThrowError(/Invalid server environment — SENTRY_DSN: .+/u);
  });

  it("rejects an empty SENTRY_DSN rather than silently disabling Sentry", () => {
    expect(() =>
      parseServerEnv({
        DATABASE_URL: VALID_DATABASE_URL,
        SENTRY_DSN: "",
      }),
    ).toThrowError(/SENTRY_DSN: must be a URL/u);
  });

  it("ignores unrelated env vars", () => {
    expect(() =>
      parseServerEnv({
        DATABASE_URL: VALID_DATABASE_URL,
        UNRELATED: "ignored",
        NODE_ENV: "test",
      }),
    ).not.toThrow();
  });

  it("names DATABASE_URL when it is missing", () => {
    expect(() => parseServerEnv({})).toThrowError(
      /Invalid server environment — DATABASE_URL: .+/u,
    );
  });

  it("reports every invalid variable in one error", () => {
    // One deploy attempt, one list of what to fix, rather than a fix-and-retry
    // loop that reveals the next problem each time.
    let message = "";
    try {
      parseServerEnv({ SENTRY_DSN: "not-a-url" });
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("SENTRY_DSN");
  });

  it("never echoes the offending value, which may be a credential", () => {
    const secretish = "postgresql://user:hunter2@db.example.test/neondb?bad";
    let message = "";
    try {
      parseServerEnv({ DATABASE_URL: secretish, SENTRY_DSN: "not-a-url" });
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("hunter2");
  });

  it("points at .env and the secrets doc so devs know how to fix it", () => {
    expect(() => parseServerEnv({ SENTRY_DSN: "not-a-url" })).toThrowError(
      /\.env.+docs\/secrets\.md/u,
    );
  });
});

describe("the redacted connection string", () => {
  // The whole reason DATABASE_URL is a Redacted rather than a string: the
  // accidental paths a credential travels are all string conversions, and each
  // of them has to produce nothing. Only an explicit unwrap yields the value.
  const password = "hunter2";
  const url = `postgresql://user:${password}@db.example.test/neondb`;

  it("renders as nothing however it is printed", () => {
    const env = parseServerEnv({ DATABASE_URL: url });

    expect(String(env.DATABASE_URL)).toBe("<redacted>");
    expect(`${env.DATABASE_URL}`).not.toContain(password);
    expect(JSON.stringify(env)).not.toContain(password);
    expect(inspect(env, { depth: 5 })).not.toContain(password);
  });

  it("yields the value only to an explicit unwrap", () => {
    expect(
      Redacted.value(parseServerEnv({ DATABASE_URL: url }).DATABASE_URL),
    ).toBe(url);
  });

  it("cannot be logged by handing the whole env to console.error", () => {
    const logged: Array<unknown> = [];
    const spy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: Array<unknown>) => {
        logged.push(...args);
      });
    try {
      console.error(
        "[db] configuration",
        parseServerEnv({ DATABASE_URL: url }),
      );
    } finally {
      spy.mockRestore();
    }

    expect(logged.map((entry) => inspect(entry)).join(" ")).not.toContain(
      password,
    );
  });
});

describe("readServerEnv", () => {
  it("reads from a supplied provider rather than the process environment", () => {
    // The substitution seam. A test proves the parser without mutating
    // process.env, and production reads through the same function with the
    // provider built from its own environment.
    const provider = ConfigProvider.fromJson({
      DATABASE_URL: VALID_DATABASE_URL,
      SENTRY_DSN: VALID_SENTRY_DSN,
    });

    const env = readServerEnv(provider);

    expect(Redacted.value(env.DATABASE_URL)).toBe(VALID_DATABASE_URL);
    expect(env.SENTRY_DSN).toBe(VALID_SENTRY_DSN);
  });
});

describe("getServerEnv", () => {
  it("validates once and returns the cached view afterwards", () => {
    const originalDsn = process.env["SENTRY_DSN"];
    const originalDatabaseUrl = process.env["DATABASE_URL"];
    try {
      delete process.env["SENTRY_DSN"];
      process.env["DATABASE_URL"] = VALID_DATABASE_URL;
      const first = getServerEnv();
      // A later mutation must not change the already-validated view.
      process.env["SENTRY_DSN"] = "not-a-url";
      expect(getServerEnv()).toBe(first);
    } finally {
      restore("SENTRY_DSN", originalDsn);
      restore("DATABASE_URL", originalDatabaseUrl);
    }
  });

  it("reads nothing at import, only when asked", async () => {
    // Importing a module that *could* query must not require a database URL:
    // the unit suite, the schema tests, and the guard scripts all import this
    // tree with no environment at all.
    const originalDatabaseUrl = process.env["DATABASE_URL"];
    delete process.env["DATABASE_URL"];
    vi.resetModules();
    try {
      const fresh = await import("./env.server");
      expect(() => fresh.getServerEnv()).toThrowError(/DATABASE_URL/u);
    } finally {
      restore("DATABASE_URL", originalDatabaseUrl);
      vi.resetModules();
    }
  });
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}
