/**
 * Guardrail: the application routes served without a Clerk session are exactly
 * these eight, and each one is here because someone wrote down why. Workflow's
 * generated protocol endpoints are outside React Router and have their own
 * exact build-output allowlist in scripts/check-workflow-build-output.ts.
 *
 * The sibling guardrail (`protected-route-cache.test.ts`) proves every route
 * *inside* the protected block refuses shared caching. Nothing proved anything
 * about the routes *outside* it, so moving a route out of the block — or adding
 * a new one beside `robots.txt` — was caught only by a reviewer noticing a
 * comment. This closes that half: a route joining the public set now fails the
 * build until it is listed here with a reason, which is the smallest thing that
 * makes "is this deliberately public?" a question someone has to answer.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { readRouteRegistry, type RouteRegistry } from "./routes-registry";

const HERE: string = dirname(fileURLToPath(import.meta.url));
const ROUTES_CONFIG_PATH: string = resolve(HERE, "../routes.ts");

interface AllowedPublicRoute {
  readonly path: string;
  readonly file: string;
  /** Why this route cannot sit behind the wall. */
  readonly reason: string;
}

const ALLOWED_PUBLIC_ROUTES: readonly AllowedPublicRoute[] = [
  {
    path: "robots.txt",
    file: "routes/robots[.]txt.ts",
    reason:
      "A crawler cannot sign in, and the file exists to tell crawlers to stay out.",
  },
  {
    path: "sign-in/*",
    file: "routes/sign-in.tsx",
    reason:
      "Clerk's sign-in flow, which is by definition reached without a session.",
  },
  {
    path: "api/cron/outbox-dispatch",
    file: "routes/api.cron.outbox-dispatch.ts",
    reason:
      "Vercel's scheduler is not a Clerk session. Its door is the CRON_SECRET bearer check inside the route.",
  },
  {
    path: "api/cron/image-enrichment",
    file: "routes/api.cron.image-enrichment.ts",
    reason:
      "Vercel's scheduler has no Clerk session; the route fails closed behind the shared CRON_SECRET bearer guard.",
  },
  {
    path: "api/cron/generation-launch",
    file: "routes/api.cron.generation-launch.ts",
    reason:
      "Vercel's scheduler has no Clerk session; the route fails closed behind the shared CRON_SECRET bearer guard and only dispatches generation launch events.",
  },
  {
    path: "api/cron/retrieval-projection",
    file: "routes/api.cron.retrieval-projection.ts",
    reason:
      "Vercel's scheduler has no Clerk session; the route fails closed behind the shared CRON_SECRET bearer guard.",
  },
  {
    path: "api/cron/storage-expiry",
    file: "routes/api.cron.storage-expiry.ts",
    reason:
      "Vercel's scheduler has no Clerk session; the route fails closed behind the shared CRON_SECRET bearer guard.",
  },
  {
    path: "api/storage/uploads/handle",
    file: "routes/api.storage.uploads.handle.ts",
    reason:
      "Vercel Blob's completion callback has no Clerk session. The same action requires Clerk for grant issuance and verifies Vercel's Ed25519 signature for callbacks.",
  },
];

const registry: RouteRegistry = readRouteRegistry(
  readFileSync(ROUTES_CONFIG_PATH, "utf8"),
);

describe("the public route set", () => {
  it("is exactly the allowlist, with nothing added quietly", () => {
    const actual: string[] = registry.publicRoutes
      .map((route) => `${route.path ?? "(index)"} -> ${route.file}`)
      .sort();
    const allowed: string[] = ALLOWED_PUBLIC_ROUTES.map(
      (route) => `${route.path} -> ${route.file}`,
    ).sort();

    expect(
      actual,
      "A route outside the protected layout block in app/routes.ts is served to anyone. If that is intended, add it to ALLOWED_PUBLIC_ROUTES with the reason it cannot sit behind the wall; if it is not, move it inside the block.",
    ).toEqual(allowed);
  });

  it("still finds the protected set, so the split is real", () => {
    // Without this, a parser that matched nothing would make the assertion
    // above pass by declaring every route public — and then fail, but for the
    // wrong reason and with the wrong message.
    expect(registry.protectedRoutes.length).toBeGreaterThan(0);
  });

  it("records a reason for every public route", () => {
    for (const route of ALLOWED_PUBLIC_ROUTES) {
      expect(route.reason.length).toBeGreaterThan(20);
    }
  });
});
