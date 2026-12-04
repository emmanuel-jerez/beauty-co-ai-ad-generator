import { test } from "@playwright/test";

/**
 * Cold-Vite warmup. Runs as the `warmup` project, which the spec project
 * depends on, so it executes after Playwright's webServer is reachable and
 * before any spec. On a cold dev server (fresh worktree, new commits,
 * cleared `.vite` cache) the first browser visits trigger dependency
 * re-optimization and manifest patching; specs that assert an empty
 * console-error list then fail with "Outdated Optimize Dep" 504s or "Failed
 * to fetch dynamically imported module" even though nothing regressed.
 *
 * This setup drives every route the specs visit until one full pass
 * completes with no churn signature, so a red spec run — cold or warm —
 * means a real regression. It retries only the specific Vite churn
 * signatures below and never loosens what the specs themselves assert;
 * anything else the app does wrong during warmup is deliberately ignored
 * here and left for the specs to catch.
 *
 * There are no server-side caches yet; when in-process TTL caches arrive,
 * add a reset step after the final pass so specs read state seeded by their
 * own fixtures rather than entries primed by these warmup visits.
 */

const WARMUP_ROUTES: readonly string[] = ["/"];

const CHURN_SIGNATURES: readonly RegExp[] = [
  /outdated optimize dep/i,
  /failed to fetch dynamically imported module/i,
  /failed to fetch manifest patches/i,
];

const MAX_PASSES = 5;
const ROUTE_SETTLE_MS = 500;
const PASS_SETTLE_MS = 2_000;

test("dev server serves every spec route without optimize or manifest churn", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000);
  page.setDefaultNavigationTimeout(60_000);

  const hostname =
    baseURL === undefined ? undefined : new URL(baseURL).hostname;
  let churn: string[] = [];
  const recordChurn = (candidate: string): void => {
    if (CHURN_SIGNATURES.some((signature) => signature.test(candidate))) {
      churn.push(candidate);
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") recordChurn(message.text());
  });
  page.on("pageerror", (error) => {
    recordChurn(error.message);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    // A same-origin 504 in dev is Vite refusing an outdated optimized dep;
    // its statusText carries the reason, so record it without the console
    // round-trip (the console copy is truncated on some Chromium builds).
    if (url.hostname === hostname && response.status() === 504) {
      churn.push(`504 ${url.pathname} (${response.statusText()})`);
    }
  });

  const failedPasses: string[] = [];
  for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
    churn = [];
    for (const route of WARMUP_ROUTES) {
      try {
        await page.goto(route, { waitUntil: "load" });
      } catch (error: unknown) {
        // A Vite full reload fired by re-optimization can abort the very
        // navigation that triggered it, so a failed goto counts as churn and
        // the next pass decides whether the server has settled.
        const message = error instanceof Error ? error.message : String(error);
        churn.push(`navigation to ${route} failed: ${message}`);
      }
      await page.waitForTimeout(ROUTE_SETTLE_MS);
    }
    await page.waitForTimeout(PASS_SETTLE_MS);
    if (churn.length === 0) {
      return;
    }
    failedPasses.push(`pass ${pass}: ${churn.join(" | ")}`);
  }
  throw new Error(
    `Dev server was still churning after ${MAX_PASSES} warmup passes; the suite would not be trustworthy. Observed:\n${failedPasses.join("\n")}`,
  );
});
