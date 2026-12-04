import { describe, expect, it, vi } from "vitest";

import {
  assertDeploymentDatabaseAllowed,
  parseDeploymentEnvironment,
  parseExpectedProductionHost,
} from "./deployment-database.server";

/**
 * The guard is a pure function over an environment name, a hostname, and a
 * reader, which is what makes every refusal below an ordinary test rather than
 * something only a deployment could demonstrate. That matters more here than
 * usual: the failure it prevents ran undetected for days precisely because
 * nothing tested it.
 */

const PRODUCTION_HOST = "ep-production-000000.us-east-1.aws.neon.tech";
const POOLED_PRODUCTION_HOST =
  "ep-production-000000-pooler.us-east-1.aws.neon.tech";
const PREVIEW_HOST = "ep-preview-111111.us-east-1.aws.neon.tech";
const POOLED_PREVIEW_HOST = "ep-preview-111111-pooler.us-east-1.aws.neon.tech";

/** A reader that fails the test if the guard consults it. */
function neverRead(): () => string | undefined {
  return () => {
    throw new Error("PRODUCTION_DATABASE_HOST must not be read here");
  };
}

describe("assertDeploymentDatabaseAllowed", () => {
  it("allows anything when there is no deployment environment", () => {
    // A developer machine, `pnpm test:db`, and the pipeline's throwaway
    // Postgres container all look like this. None is a deployment, and the
    // rule is about deployments — a guard that fired here would refuse the
    // local database work this repository does every day.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: undefined,
        databaseHost: PRODUCTION_HOST,
        readExpectedProductionHost: neverRead(),
      }),
    ).not.toThrow();
  });

  it("allows production without consulting the production host at all", () => {
    // Production is allowed its own database, and — the point of the reader
    // being lazy — must not be able to fail on a variable it never uses. A
    // stray newline pasted into PRODUCTION_DATABASE_HOST would otherwise stop
    // production opening connections through a guard with nothing to say about
    // production.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "production",
        databaseHost: PRODUCTION_HOST,
        readExpectedProductionHost: neverRead(),
      }),
    ).not.toThrow();
  });

  it.each(["preview", "development"])(
    "refuses a %s deployment pointed at production",
    (environment) => {
      expect(() =>
        assertDeploymentDatabaseAllowed({
          deploymentEnvironment: environment,
          databaseHost: PRODUCTION_HOST,
          readExpectedProductionHost: () => PRODUCTION_HOST,
        }),
      ).toThrow(/must not read or write production's database/u);
    },
  );

  it("allows a preview deployment on its own database", () => {
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost: PREVIEW_HOST,
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).not.toThrow();
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace", "   "],
  ])(
    "refuses a preview deployment when the production host is %s",
    (_label, value) => {
      // D-PEI-1: a deployment that cannot tell whether its database is
      // production's is refused. The deployment nobody configured is the one
      // most likely to be pointed somewhere it should not be, so allowing it
      // would forfeit the guard exactly where it earns its keep.
      expect(() =>
        assertDeploymentDatabaseAllowed({
          deploymentEnvironment: "preview",
          databaseHost: PREVIEW_HOST,
          readExpectedProductionHost: () => value,
        }),
      ).toThrow(/PRODUCTION_DATABASE_HOST is unset/u);
    },
  );

  it("reads the production host once, and only when it matters", () => {
    const read = vi.fn(() => PRODUCTION_HOST);

    assertDeploymentDatabaseAllowed({
      deploymentEnvironment: "preview",
      databaseHost: PREVIEW_HOST,
      readExpectedProductionHost: read,
    });

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("names the environment it believes it is in", () => {
    // The message is read by whoever is trying to make a deployment work, so
    // it has to say which deployment refused and what it compared.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost: PRODUCTION_HOST,
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).toThrow(new RegExp(`"preview" deployment.*${PRODUCTION_HOST}`, "su"));
  });

  it("compares the host it was given, not a prefix of it", () => {
    // A neighbouring branch's endpoint can share a prefix with production's.
    // Equality, never `startsWith`, or the guard would refuse a database it
    // has no business refusing.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost: `${PRODUCTION_HOST}.example.test`,
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).not.toThrow();
  });

  it.each([
    [
      "the pooled host against the direct variable",
      POOLED_PRODUCTION_HOST,
      PRODUCTION_HOST,
    ],
    [
      "the direct host against a pooled variable",
      PRODUCTION_HOST,
      POOLED_PRODUCTION_HOST,
    ],
    ["both spelled pooled", POOLED_PRODUCTION_HOST, POOLED_PRODUCTION_HOST],
  ])("recognises production with %s", (_label, databaseHost, expectedHost) => {
    // Neon builds the pooled hostname by appending `-pooler` to the endpoint
    // id, and keeps the pooled endpoint always available, so one database
    // answers to two names while PRODUCTION_DATABASE_HOST can hold only one.
    // Comparing the raw strings meant pasting production's pooled URL into a
    // preview environment reproduced the whole 2026-08-25 incident with the
    // guard in place and silent — and the pooled string is the one Neon's
    // console hands out by default.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost,
        readExpectedProductionHost: () => expectedHost,
      }),
    ).toThrow(/must not read or write production's database/u);
  });

  it("still allows a preview deployment on its own pooled database", () => {
    // The other half of the same property: normalizing must not make every
    // pooled host look like production's. The endpoint ids differ, so these
    // stay different databases under either spelling.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost: POOLED_PREVIEW_HOST,
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).not.toThrow();
  });

  it("normalizes the endpoint id only, not the rest of the name", () => {
    // `-pooler` is stripped from the first label and nowhere else, so a host
    // that happens to carry the word further along is still a different host.
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: "preview",
        databaseHost: "ep-production-000000.us-east-1-pooler.aws.neon.tech",
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).not.toThrow();
  });

  it("ignores whitespace around the environment name", () => {
    expect(() =>
      assertDeploymentDatabaseAllowed({
        deploymentEnvironment: " preview ",
        databaseHost: PRODUCTION_HOST,
        readExpectedProductionHost: () => PRODUCTION_HOST,
      }),
    ).toThrow(/must not read or write production's database/u);
  });
});

describe("reading the deployment signals", () => {
  it("reads each variable and treats absence as absence", () => {
    expect(
      parseDeploymentEnvironment({
        VERCEL_ENV: "preview",
      }),
    ).toBe("preview");
    expect(
      parseExpectedProductionHost({
        PRODUCTION_DATABASE_HOST: PRODUCTION_HOST,
      }),
    ).toBe(PRODUCTION_HOST);
    expect(parseDeploymentEnvironment({})).toBeUndefined();
    expect(parseExpectedProductionHost({})).toBeUndefined();
  });

  it("rejects a host with surrounding whitespace rather than trimming it away", () => {
    // A pasted value with a stray newline is a mistake worth naming: silently
    // trimming it would hide a variable an operator should fix, and the two
    // statements this guard compares have to be exact.
    expect(() =>
      parseExpectedProductionHost({
        PRODUCTION_DATABASE_HOST: `${PRODUCTION_HOST}\n`,
      }),
    ).toThrow(/PRODUCTION_DATABASE_HOST/u);
  });

  it("reads the two variables independently", () => {
    // The separation is what keeps a malformed production host away from a
    // deployment that never consults it.
    expect(
      parseDeploymentEnvironment({
        VERCEL_ENV: "production",
        PRODUCTION_DATABASE_HOST: `${PRODUCTION_HOST}\n`,
      }),
    ).toBe("production");
  });
});
