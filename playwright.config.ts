import { defineConfig, devices } from "@playwright/test";

import { playwrightTraceMode } from "./scripts/playwright-artifact-policy";
import { vercelBypassStorageStatePath } from "./scripts/vercel-bypass";

// Two targets, one suite. With E2E_BASE_URL set, the suite runs against an
// already-deployed build — the pipeline's `preview-smoke` job points it at the
// preview deployment it just created — so there is no dev server to start and
// no cold-Vite warmup to run. Without it, the suite self-hosts the app the way
// it always has: preflight, dev server on a strict port, warmup before specs,
// /robots.txt as the readiness probe.
//
// Every consumer depends on `clerk-setup`, which trades CLERK_SECRET_KEY for a
// Testing Token so the authenticated smoke can sign in a real development-
// instance user (tests/e2e/clerk.setup.ts). External consumers independently
// depend on `vercel-bypass-setup`, which exchanges the raw Vercel bypass secret
// once at the exact preview origin and persists only the resulting cookie. Both
// modes need the Clerk keys; locally that means `bws run -- pnpm test:e2e`, and
// scripts/e2e-port-preflight.mjs names whichever key is missing instead of
// letting the webServer probe time out opaquely.
const externalBaseURL = process.env["E2E_BASE_URL"];
const port = Number.parseInt(process.env["PLAYWRIGHT_PORT"] ?? "4173", 10);
const baseURL = externalBaseURL ?? `http://127.0.0.1:${port}`;
const isCI = Boolean(process.env["CI"]);
const bypassStorageState =
  externalBaseURL === undefined
    ? undefined
    : vercelBypassStorageStatePath(externalBaseURL);

const chromium = { ...devices["Desktop Chrome"], channel: "chromium" };

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  // The deployed target carries a derived Vercel bypass cookie and Clerk
  // session material. Its masked console output is retained, but an HTML
  // report must not persist those credentials as an unredacted artifact.
  reporter:
    isCI && externalBaseURL === undefined
      ? [["list"], ["html", { open: "never" }]]
      : "list",
  use: {
    baseURL,
    screenshot: "only-on-failure",
    // Deployed traces record the derived Vercel bypass cookie and authenticated
    // Clerk storage. Local mode retains traces because its diagnostics stay on
    // the developer machine and no Vercel bypass state exists there.
    trace: playwrightTraceMode(externalBaseURL),
    video: "retain-on-failure",
  },
  ...(externalBaseURL === undefined
    ? {
        webServer: {
          // The preflight runs only when Playwright could not reuse an
          // existing healthy server; it fails fast, naming the process
          // squatting on the port or the credential missing from the
          // environment, instead of the opaque strict-port abort / webServer
          // timeout.
          command: `node scripts/e2e-port-preflight.mjs ${port} && pnpm dev --host 127.0.0.1 --port ${port} --strictPort`,
          url: `${baseURL}/robots.txt`,
          reuseExistingServer: !isCI,
          timeout: 120_000,
        },
      }
    : {}),
  projects: [
    {
      // Obtains the Clerk Testing Token every spec's sign-in relies on.
      name: "clerk-setup",
      testMatch: /clerk\.setup\.ts/,
    },
    ...(externalBaseURL === undefined
      ? [
          {
            // Cold-Vite warmup (tests/e2e/warmup.setup.ts): drives the spec
            // routes until a full pass shows no optimize/manifest churn, so
            // first runs on a cold dev server are as trustworthy as warm
            // ones. Pointless against a deployed build, so the external mode
            // skips it.
            name: "warmup",
            testMatch: /warmup\.setup\.ts/,
            dependencies: ["clerk-setup"],
            use: chromium,
          },
          {
            name: "chromium",
            use: chromium,
            dependencies: ["warmup"],
          },
        ]
      : [
          {
            // Writes cookie state even when protection is disabled (an empty
            // state file), so the consumer has one unconditional external-mode
            // dependency. Retries are deliberately zero: origin pinning and
            // maxRedirects: 0 provide confinement; this preserves the narrower
            // claim that a run presents the raw secret exactly once.
            name: "vercel-bypass-setup",
            testMatch: /vercel-bypass\.setup\.ts/,
            retries: 0,
            teardown: "vercel-bypass-teardown",
          },
          {
            // Removes the derived credential after all dependent tests finish,
            // which matters most for operator-run external smoke sessions.
            name: "vercel-bypass-teardown",
            testMatch: /vercel-bypass\.teardown\.ts/,
          },
          {
            name: "chromium",
            use: { ...chromium, storageState: bypassStorageState },
            dependencies: ["clerk-setup", "vercel-bypass-setup"],
          },
        ]),
  ],
});
