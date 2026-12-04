import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import { authorizeCronRequest } from "./cron-auth.server";

const SECRET = "a-sufficiently-long-cron-secret";

/**
 * The configured secret reaches this check redacted, so every case builds one.
 * That is the point of the type: a route cannot hand the comparison a bare
 * string it read from somewhere, and nothing between the parser and here can
 * print it.
 */
const CONFIGURED = Redacted.make(SECRET);

describe("authorizeCronRequest", () => {
  it("admits a request carrying the configured secret", () => {
    expect(
      authorizeCronRequest({
        authorizationHeader: `Bearer ${SECRET}`,
        secret: CONFIGURED,
      }),
    ).toEqual({ kind: "authorized" });
  });

  it("refuses every request when no secret is configured", () => {
    // A scheduled route with no secret is a public endpoint that mutates the
    // database, so "not configured" has to deny rather than admit.
    expect(
      authorizeCronRequest({
        authorizationHeader: "Bearer anything",
        secret: undefined,
      }),
    ).toEqual({ kind: "unconfigured" });
  });

  it("treats an empty secret as no secret", () => {
    expect(
      authorizeCronRequest({
        authorizationHeader: "Bearer ",
        secret: Redacted.make(""),
      }),
    ).toEqual({ kind: "unconfigured" });
  });

  it("refuses a request with no Authorization header", () => {
    expect(
      authorizeCronRequest({ authorizationHeader: null, secret: CONFIGURED }),
    ).toEqual({ kind: "unauthorized" });
  });

  it("refuses the bare secret without the Bearer scheme", () => {
    expect(
      authorizeCronRequest({ authorizationHeader: SECRET, secret: CONFIGURED }),
    ).toEqual({ kind: "unauthorized" });
  });

  it("refuses a secret that only shares a prefix", () => {
    expect(
      authorizeCronRequest({
        authorizationHeader: `Bearer ${SECRET.slice(0, -1)}x`,
        secret: CONFIGURED,
      }),
    ).toEqual({ kind: "unauthorized" });
  });

  it("refuses a longer header that starts with the right value", () => {
    // The padded comparison has to fold the length back in, or a truncated or
    // extended token would compare equal.
    expect(
      authorizeCronRequest({
        authorizationHeader: `Bearer ${SECRET}extra`,
        secret: CONFIGURED,
      }),
    ).toEqual({ kind: "unauthorized" });
  });

  it("refuses a shorter header that is a prefix of the right value", () => {
    expect(
      authorizeCronRequest({
        authorizationHeader: `Bearer ${SECRET.slice(0, 8)}`,
        secret: CONFIGURED,
      }),
    ).toEqual({ kind: "unauthorized" });
  });
});
