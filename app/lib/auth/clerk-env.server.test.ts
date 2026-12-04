import { inspect } from "node:util";

import * as ConfigProvider from "effect/ConfigProvider";
import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import {
  getClerkFrontendApiHost,
  parseClerkEnv,
  readClerkEnv,
} from "./clerk-env.server";

const PUBLISHABLE_KEY = `pk_test_${btoa("example.clerk.accounts.dev$")}`;
const SECRET_KEY = "sk_test_0123456789abcdefghijklmnop";

// Built from parts so secret scanners do not mistake this fake key for a real one.
const LIVE_SECRET_KEY = ["sk", "live", "0123456789abcdefghijklmnop"].join("_");

function env(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    CLERK_SECRET_KEY: SECRET_KEY,
    ...overrides,
  };
}

describe("parseClerkEnv", () => {
  it("accepts a development key pair", () => {
    const clerk = parseClerkEnv(env({}));

    expect(clerk.CLERK_PUBLISHABLE_KEY).toBe(PUBLISHABLE_KEY);
    expect(Redacted.value(clerk.CLERK_SECRET_KEY)).toBe(SECRET_KEY);
  });

  it("accepts a production key pair", () => {
    const live = env({
      CLERK_PUBLISHABLE_KEY: `pk_live_${btoa("clerk.example.com$")}`,
      CLERK_SECRET_KEY: LIVE_SECRET_KEY,
    });

    expect(Redacted.value(parseClerkEnv(live).CLERK_SECRET_KEY)).toBe(
      LIVE_SECRET_KEY,
    );
  });

  it.each([
    ["CLERK_PUBLISHABLE_KEY", "CLERK_PUBLISHABLE_KEY"],
    ["CLERK_SECRET_KEY", "CLERK_SECRET_KEY"],
  ])("names %s when it is missing", (_label: string, variable: string) => {
    expect(() => parseClerkEnv(env({ [variable]: undefined }))).toThrowError(
      new RegExp(variable, "u"),
    );
  });

  it("catches the two keys swapped between variables", () => {
    // The mistake that actually happens, and the one that would otherwise
    // present as a working build that cannot verify a single session.
    expect(() =>
      parseClerkEnv(
        env({
          CLERK_PUBLISHABLE_KEY: SECRET_KEY,
          CLERK_SECRET_KEY: PUBLISHABLE_KEY,
        }),
      ),
    ).toThrowError(/CLERK_PUBLISHABLE_KEY|CLERK_SECRET_KEY/u);
  });

  it("rejects a key with whitespace a copy-paste left behind", () => {
    expect(() =>
      parseClerkEnv(env({ CLERK_SECRET_KEY: `${SECRET_KEY}\n` })),
    ).toThrowError(/whitespace/u);
  });

  it("never puts key material in the failure message", () => {
    let message = "";
    try {
      parseClerkEnv(
        env({ CLERK_SECRET_KEY: "sk_wrong_0123456789abcdefghijklmnop" }),
      );
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).not.toContain("0123456789abcdefghijklmnop");
    expect(message).toContain("docs/secrets.md");
  });

  it("points a reader at where the values actually live", () => {
    expect(() => parseClerkEnv({})).toThrowError(/Bitwarden/u);
  });
});

describe("the redacted secret key", () => {
  // The SDK reads CLERK_SECRET_KEY from the platform environment itself and
  // offers no seam for handing it one, so this repository never unwraps it. The
  // value of holding it at all is that it is judged, and that it cannot print.
  it("renders as nothing however it is printed", () => {
    const clerk = parseClerkEnv(env({}));

    expect(String(clerk.CLERK_SECRET_KEY)).toBe("<redacted>");
    expect(JSON.stringify(clerk)).not.toContain(SECRET_KEY);
    expect(inspect(clerk, { depth: 5 })).not.toContain(SECRET_KEY);
  });

  it("leaves the publishable key readable, because the browser gets it anyway", () => {
    expect(JSON.stringify(parseClerkEnv(env({})))).toContain(PUBLISHABLE_KEY);
  });
});

describe("readClerkEnv", () => {
  it("reads from a supplied provider rather than the process environment", () => {
    const clerk = readClerkEnv(
      ConfigProvider.fromJson({
        CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
        CLERK_SECRET_KEY: SECRET_KEY,
      }),
    );

    expect(Redacted.value(clerk.CLERK_SECRET_KEY)).toBe(SECRET_KEY);
  });
});

describe("getClerkFrontendApiHost", () => {
  // The security policy is stamped onto every response, including routes that
  // need no Clerk instance. A misconfiguration must fail at the auth wall, where
  // the message can explain itself, not on robots.txt.
  it("returns nothing instead of throwing when Clerk is unconfigured", () => {
    const originalPublishableKey = process.env["CLERK_PUBLISHABLE_KEY"];
    const originalSecretKey = process.env["CLERK_SECRET_KEY"];
    delete process.env["CLERK_PUBLISHABLE_KEY"];
    delete process.env["CLERK_SECRET_KEY"];

    try {
      expect(getClerkFrontendApiHost()).toBeUndefined();
    } finally {
      if (originalPublishableKey !== undefined) {
        process.env["CLERK_PUBLISHABLE_KEY"] = originalPublishableKey;
      }
      if (originalSecretKey !== undefined) {
        process.env["CLERK_SECRET_KEY"] = originalSecretKey;
      }
    }
  });
});
