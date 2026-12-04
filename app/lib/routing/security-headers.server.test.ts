import { describe, expect, it } from "vitest";

import {
  applySecurityHeaders,
  buildSecurityHeaders,
} from "./security-headers.server";

// The security-header set is load-bearing for the whole app: the root
// middleware stamps it onto every response. This test pins the posture so a
// header dropped in a later root or policy edit fails the suite instead of
// passing every gate until the e2e smoke exists.
const CLERK_HOST = "example-instance.clerk.accounts.dev";

describe("security headers", () => {
  it("applies every policy header to a response", () => {
    const response = applySecurityHeaders(new Response("ok"), CLERK_HOST);

    for (const [header, value] of Object.entries(
      buildSecurityHeaders(CLERK_HOST),
    )) {
      expect(response.headers.get(header)).toBe(value);
    }
  });

  it("keeps the load-bearing posture headers intact", () => {
    const headers = buildSecurityHeaders(CLERK_HOST);
    const csp = headers["Content-Security-Policy"];

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Strict-Transport-Security"]).toContain("max-age=31536000");
    expect(headers["X-Robots-Tag"]).toContain("noindex");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
  });

  it("overwrites a conflicting header set earlier in the chain", () => {
    const response = new Response("ok", {
      headers: { "X-Frame-Options": "SAMEORIGIN" },
    });

    applySecurityHeaders(response, CLERK_HOST);

    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  });

  // Sign-in loads Clerk's script from the instance host and then talks to it,
  // so both directives have to name it. This is the assertion that would have
  // caught a policy built for a development instance being shipped to a
  // production one.
  it("allows the Clerk instance host to load scripts and be called", () => {
    const csp = buildSecurityHeaders(CLERK_HOST)["Content-Security-Policy"];

    expect(csp).toContain(
      `script-src 'self' 'unsafe-inline' https://${CLERK_HOST}`,
    );
    expect(csp).toContain(`connect-src 'self' https://${CLERK_HOST}`);
    expect(csp).toContain("https://img.clerk.com");
    expect(csp).toContain("https://challenges.cloudflare.com");
  });

  // A browser upload is a request to the Blob API, and a preview is an image
  // fetched from the private store's own host. Both are blocked by
  // `default-src 'self'` unless the policy names them, so this is the assertion
  // that would have caught the upload panel shipping against a policy that
  // could not reach storage.
  it("allows the private Blob store to be uploaded to and previewed from", () => {
    const csp = buildSecurityHeaders(CLERK_HOST)["Content-Security-Policy"];

    expect(csp).toContain("connect-src");
    expect(csp?.split("; ")).toContainEqual(
      expect.stringMatching(/^connect-src .*https:\/\/vercel\.com/u),
    );
    expect(csp?.split("; ")).toContainEqual(
      expect.stringMatching(
        /^img-src .*https:\/\/\*\.private\.blob\.vercel-storage\.com/u,
      ),
    );
  });

  it("names no Clerk origin when the host is unknown", () => {
    const csp = buildSecurityHeaders(undefined)["Content-Security-Policy"];

    expect(csp).toContain(
      "script-src 'self' 'unsafe-inline' https://challenges",
    );
    expect(csp).not.toContain("clerk.accounts.dev");
    // No wildcard stand-in: an unreadable publishable key must not widen the
    // policy for every Clerk-shaped host on the internet.
    expect(csp).not.toContain("*.clerk");
  });
});
