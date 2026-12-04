import { describe, expect, it } from "vitest";

import { clerkFrontendApiHostFromPublishableKey } from "./clerk-frontend-api";

/**
 * The host these keys encode is what the Content-Security-Policy allows, so
 * getting it wrong is a sign-in page that renders nothing. The two positive
 * cases are the two shapes that exist: a development instance on
 * `clerk.accounts.dev` and a production instance on a customer domain.
 */
function publishableKey(kind: "test" | "live", host: string): string {
  return `pk_${kind}_${btoa(`${host}$`)}`;
}

describe("Clerk frontend API host derivation", () => {
  it("reads a development instance host", () => {
    expect(
      clerkFrontendApiHostFromPublishableKey(
        publishableKey("test", "hopeful-mammal-66.clerk.accounts.dev"),
      ),
    ).toBe("hopeful-mammal-66.clerk.accounts.dev");
  });

  it("reads a production instance host", () => {
    expect(
      clerkFrontendApiHostFromPublishableKey(
        publishableKey("live", "clerk.beautyco.example"),
      ),
    ).toBe("clerk.beautyco.example");
  });

  it("reads a key whose payload carries no terminator", () => {
    expect(
      clerkFrontendApiHostFromPublishableKey(
        `pk_test_${btoa("clerk.example.com")}`,
      ),
    ).toBe("clerk.example.com");
  });

  it.each([
    ["an empty string", ""],
    ["a secret key", "sk_test_abcdef"],
    ["a key with no payload", "pk_test_"],
    ["something that is not a key at all", "hello"],
  ])("derives nothing from %s", (_label: string, key: string) => {
    expect(clerkFrontendApiHostFromPublishableKey(key)).toBeUndefined();
  });

  it("derives nothing from a payload that is not base64", () => {
    expect(
      clerkFrontendApiHostFromPublishableKey("pk_test_!!!not-base64!!!"),
    ).toBeUndefined();
  });

  it.each([
    ["a space", "not a host"],
    ["a CSP directive separator", "evil.example.com; script-src *"],
    ["a scheme", "https://clerk.example.com"],
    ["a path", "clerk.example.com/inject"],
  ])(
    "refuses a decoded payload containing %s",
    (_label: string, payload: string) => {
      // A decoded value is only allowed into a CSP directive when it is a bare
      // hostname. Anything else could change the meaning of the whole header
      // rather than just its own entry.
      expect(
        clerkFrontendApiHostFromPublishableKey(
          `pk_live_${btoa(`${payload}$`)}`,
        ),
      ).toBeUndefined();
    },
  );
});
