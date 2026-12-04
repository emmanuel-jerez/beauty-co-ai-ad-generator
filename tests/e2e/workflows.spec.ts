import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import type { Page, Response } from "@playwright/test";

import { expect, test } from "./fixtures/e2e-test";

/**
 * The Phase 3 delivery surface on a served build: the four deliverable
 * workspaces and the Workflow Center are behind the wall, reachable from the
 * shell, and answer as the application intends — a creator sees them, anyone
 * else is told why not, an unknown run is a generic 404, and a filter outside
 * the vocabulary is refused. Starting a real generation is deliberately not
 * here: that needs governed configuration rows, an OpenAI credential, and a
 * budget, and belongs to the live acceptance an operator performs on the
 * shared Preview after merge (README § Individual generation).
 */

const DELIVERABLE_PAGES: ReadonlyArray<{
  readonly path: string;
  readonly heading: string;
}> = [
  { path: "/advertorial", heading: "Advertorial" },
  { path: "/creator-brief", heading: "Creator brief" },
  { path: "/tof-ad", heading: "Top-of-funnel ad" },
  { path: "/bof-ad", heading: "Bottom-of-funnel ad" },
];

/** A well-formed run id that no database will ever have issued. */
const MISSING_RUN_ID = "00000000-0000-4000-8000-000000000000";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `The authenticated Workflow Center smoke needs ${name} in the environment. Locally: a dedicated user in the Clerk development instance, injected via \`bws run -- pnpm test:e2e\`; in CI: the preview-smoke job's variables.`,
    );
  }
  return value;
}

for (const path of [
  "/workflows",
  ...DELIVERABLE_PAGES.map((page) => page.path),
  `/advertorial/${MISSING_RUN_ID}`,
]) {
  test(`${path} sends an anonymous visitor to sign-in`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in/u);
  });
}

test("a signed-in employee reaches the Workflow Center and every deliverable workspace the shell links to", async ({
  page,
}) => {
  const emailAddress = requiredEnv("E2E_CLERK_USER_EMAIL");
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in");
  await clerk.signIn({ page, emailAddress });

  await open(page, "/");
  // Home derives this capability from the verified session without exposing
  // raw scope names. The smoke user's scopes are an operator decision, so the
  // expectations below follow the capability the deployment gave them rather
  // than assuming one.
  const isCreator = await page
    .getByRole("heading", { name: "Start new creative" })
    .isVisible();

  const navigation = page.getByRole("navigation", { name: "Workspace" });
  await expect(
    navigation.getByRole("link", { name: "Workflows" }),
  ).toHaveAttribute("href", "/workflows");
  for (const deliverable of DELIVERABLE_PAGES) {
    await expect(
      navigation.getByRole("link", { name: shellLabel(deliverable.path) }),
    ).toHaveAttribute("href", deliverable.path);
  }

  const center = await open(page, "/workflows");
  const cacheControl = center.headers()["cache-control"] ?? "";
  expect(cacheControl).toContain("private");
  expect(cacheControl).toContain("no-store");

  if (!isCreator) {
    // The server-side scope check is the enforcement, and its denial explains
    // itself; the shell showing the link is never the gate (brief §18.1).
    expect(center.status()).toBe(403);
    await expect(page.getByText("Creator access is required.")).toBeVisible();
    return;
  }

  expect(center.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Workflow Center" }),
  ).toBeVisible();
  const filters = page.getByRole("navigation", { name: "Workflow filters" });
  if (await filters.isVisible()) {
    await expect(
      filters.getByRole("link", { name: /^All \(\d+\)$/u }),
    ).toHaveAttribute("aria-current", "page");

    // The filter is the URL, not client state, so a filtered view is a plain
    // document request that survives a refresh. Asserted through navigation
    // rather than a link click: the local dev server pushes an HMR full reload
    // after a route's first data request, which races a client-side transition
    // and has nothing to do with the served application.
    await expect(
      filters.getByRole("link", { name: /^Failed \(\d+\)$/u }),
    ).toHaveAttribute("href", "/workflows?status=failed");
    const filtered = await open(page, "/workflows?status=failed");
    expect(filtered.status()).toBe(200);
    await expect(
      filters.getByRole("link", { name: /^Failed \(\d+\)$/u }),
    ).toHaveAttribute("aria-current", "page");
    await page.reload();
    await expect(
      filters.getByRole("link", { name: /^Failed \(\d+\)$/u }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      filters.getByRole("link", { name: /^All \(\d+\)$/u }),
    ).not.toHaveAttribute("aria-current", "page");
  } else {
    await expect(page.getByText(/No generation runs yet/u)).toBeVisible();
  }

  for (const deliverable of DELIVERABLE_PAGES) {
    const response = await open(page, deliverable.path);
    expect(response.status(), deliverable.path).toBe(200);
    await expect(
      page.getByRole("heading", { name: deliverable.heading, level: 1 }),
    ).toBeVisible();
  }

  // Acting on a well-formed but unknown run through the Workflow Center is
  // the same 404 another owner's run would get: the action re-reads ownership
  // from the row and reveals nothing about runs that are not the caller's.
  const missing = await page.request.post("/workflows", {
    form: { intent: "cancel", workflowId: MISSING_RUN_ID },
    maxRedirects: 0,
  });
  expect(missing.status()).toBe(404);

  const badFilter = await open(page, "/workflows?status=bogus");
  expect(badFilter.status()).toBe(400);
});

/**
 * Navigate and return the document response. Clerk's sign-in card navigates
 * on its own once the ticket session becomes active, and Chromium aborts a
 * navigation started while another is still in flight, so the first visit
 * after sign-in is retried once that navigation has landed.
 */
async function open(page: Page, path: string): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await page.goto(path);
      if (response === null) {
        throw new Error(`Navigating to ${path} produced no response.`);
      }
      return response;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= 3 || !message.includes("ERR_ABORTED")) throw error;
      await page.waitForLoadState("load");
    }
  }
}

function shellLabel(path: string): string {
  switch (path) {
    case "/advertorial":
      return "Advertorial";
    case "/creator-brief":
      return "Creator brief";
    case "/tof-ad":
      return "TOF ad";
    case "/bof-ad":
      return "BOF ad";
    default:
      throw new Error(`no shell label for ${path}`);
  }
}
