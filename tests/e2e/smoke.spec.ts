import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";

import { expect, test } from "./fixtures/e2e-test";

/**
 * The deployed-surface smoke. Everything here holds on both targets the suite
 * supports — the local dev server and the preview deployment the pipeline's
 * `preview-smoke` job points E2E_BASE_URL at — because each assertion is about
 * the application's own behavior, not the host in front of it.
 *
 * What it proves that no unit test can: the auth wall, the security headers,
 * the cache posture, and the robots policy as a real browser and a real HTTP
 * client observe them on a served build; and — the authenticated half — that
 * Clerk sign-in, the accessScopes claim, the Neon identity read, and the
 * Content-Security-Policy survive contact with the real Clerk instance. The
 * CSP console check exists because the policy's unit test pins the header's
 * shape, not what a browser does with it (raised in MR !6 review).
 */

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `The authenticated smoke needs ${name} in the environment. Locally: a dedicated user in the Clerk development instance, injected via \`bws run -- pnpm test:e2e\`; in CI: the preview-smoke job's variables.`,
    );
  }
  return value;
}

/** Security headers this application requires on the served response. */
function expectOwnedSecurityHeaders(headers: Record<string, string>): void {
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  // Vercel may add its own noindex directive to preview responses, so require
  // the safety property without coupling the smoke to a byte-exact merge.
  expect(headers["x-robots-tag"]).toContain("noindex");
  expect(headers["permissions-policy"]).toContain("camera=()");

  // The policy names the one Clerk host this deployment talks to, derived
  // from the publishable key, so byte equality would couple this spec to a
  // Clerk instance. The two directives asserted are instance-independent:
  // nothing may frame this app, and avatars come only from Clerk's proxy.
  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("img-src 'self' data: https://img.clerk.com");

  // Present always; the exact value is the host's on *.vercel.app, where
  // Vercel enforces its own preloaded HSTS.
  expect(headers["strict-transport-security"]).toBeTruthy();
}

test("the auth wall redirects an anonymous visitor to sign-in", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("every page carries the security header set", async ({ request }) => {
  const response = await request.get("/sign-in");
  expect(response.status()).toBe(200);
  expectOwnedSecurityHeaders(response.headers());
});

test("robots.txt denies every crawler", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const body = await response.text();
  expect(body.startsWith("User-agent: *\nDisallow: /\n")).toBe(true);
  expect(response.headers()["x-robots-tag"]).toContain("noindex");
});

for (const path of ["/api/cron/outbox-dispatch", "/api/cron/storage-expiry"]) {
  test(`${path} answers 401 to an unauthenticated caller`, async ({
    request,
  }) => {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    // The body proves it was this application's bearer guard that refused —
    // not a host-level challenge answering 401 in front of it.
    const body: unknown = await response.json();
    expect(body).toMatchObject({ success: false });
  });
}

for (const path of [
  "/.well-known/workflow/v1/flow",
  "/.well-known/workflow/v1/step",
  "/.well-known/workflow/v1/webhook/not-a-valid-capability-token",
]) {
  test(`${path} is not an anonymous application API`, async ({ request }) => {
    const response = await request.post(path, { data: {} });
    // With the deployment-protection bypass already established, 404 proves
    // the Workflow runtime itself refused an ordinary HTTP call. Flow and step
    // are queue-only; a webhook is reachable only through its capability path.
    expect(response.status()).toBe(404);
  });
}

test("an invited user signs in, reaches home, and trips no CSP violation", async ({
  page,
}) => {
  const emailAddress = requiredEnv("E2E_CLERK_USER_EMAIL");

  const cspViolations: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      /content security policy|refused to (load|connect|frame|execute|apply)/iu.test(
        message.text(),
      )
    ) {
      cspViolations.push(message.text());
    }
  });

  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, emailAddress });

  const response = await page.goto("/");
  if (response === null) {
    throw new Error("Navigating to / after sign-in produced no response.");
  }
  expect(response.status()).toBe(200);

  // The internal-tool cache posture, on a served protected page (invariant:
  // nothing behind the wall may land in a shared cache).
  const cacheControl = response.headers()["cache-control"] ?? "";
  expect(cacheControl).toContain("private");
  expect(cacheControl).toContain("no-store");
  expectOwnedSecurityHeaders(response.headers());

  await expect(
    page.getByRole("heading", { name: "Beauty Co. Creative Workspace" }),
  ).toBeVisible();
  // The stronger half of the proof: the name is read from the Neon `users`
  // row Clerk synchronization wrote, not from the session token.
  await expect(page.getByText(/Signed in as/u)).toBeVisible();

  expect(cspViolations).toEqual([]);
});
