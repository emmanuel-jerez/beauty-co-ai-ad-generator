/**
 * Guardrail: every route mounted under `protected.tsx` must return a
 * `Cache-Control` a shared cache will not store.
 *
 * The failure mode this exists for is specific and silent. Vercel's edge cache
 * stores any response carrying `s-maxage`, `stale-while-revalidate`, or
 * `public` as a shared asset. A cached protected page is served without ever
 * running the layout's middleware, so the auth wall does not run either — and
 * authenticated HTML reaches whoever asks next, signed in or not. No test that
 * exercises one route can catch that; what catches it is asserting the property
 * for every route in the protected set, including the ones added after this
 * file was written.
 *
 * It works structurally, from `app/routes.ts`, rather than from a hand-kept
 * list, because a hand-kept list is exactly what someone adding a route
 * forgets. Ported from the reference repository's `protected-route-cache.test.ts`.
 *
 * The registry parsing lives in `./routes-registry`, shared with
 * `public-route-allowlist.test.ts`: the two guardrails cover the two sides of
 * the same boundary, and a parser kept in duplicate is a parser that stops
 * matching in one copy without anyone noticing.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { HeadersFunction } from "react-router";
import { describe, expect, it } from "vitest";

import { PROTECTED_LAYOUT, readRouteRegistry } from "./routes-registry";

const HERE: string = dirname(fileURLToPath(import.meta.url));
const ROUTES_CONFIG_PATH: string = resolve(HERE, "../routes.ts");
const PUBLIC_CACHEABLE_PATTERN: RegExp =
  /s-maxage|stale-while-revalidate|\bpublic\b/iu;

interface RouteHeadersArgs {
  loaderHeaders: Headers;
  parentHeaders: Headers;
  actionHeaders: Headers;
  errorHeaders: Headers | undefined;
}

function isHeadersFunction(value: unknown): value is HeadersFunction {
  return typeof value === "function";
}

function buildHeadersArgs(): RouteHeadersArgs {
  return {
    loaderHeaders: new Headers(),
    parentHeaders: new Headers(),
    actionHeaders: new Headers(),
    errorHeaders: undefined,
  };
}

function toImportSpecifier(routeFile: string): string {
  const stripped: string = routeFile
    .replace(/^routes\//u, "")
    .replace(/\.tsx?$/u, "");
  return `./${stripped}`;
}

const protectedRouteFiles: string[] = readRouteRegistry(
  readFileSync(ROUTES_CONFIG_PATH, "utf8"),
).protectedRoutes.map((route) => route.file);

describe("protected routes must not be edge-cacheable", () => {
  it("discovers the protected routes from app/routes.ts", () => {
    expect(protectedRouteFiles.length).toBeGreaterThan(0);
  });

  it.each(protectedRouteFiles)(
    "%s carries a private, non-cacheable Cache-Control",
    async (routeFile: string) => {
      const specifier: string = toImportSpecifier(routeFile);
      const routeModule: Record<string, unknown> = await import(specifier);
      const headersExport: unknown = routeModule["headers"];
      if (!isHeadersFunction(headersExport)) {
        throw new Error(
          `${routeFile} is mounted under ${PROTECTED_LAYOUT} but exports no \`headers\` function. ` +
            "Return `Cache-Control: private, no-store` — see rules/route-modules.md.",
        );
      }

      const headers: Headers = new Headers(headersExport(buildHeadersArgs()));
      const cacheControl: string = headers.get("Cache-Control") ?? "";

      expect(
        cacheControl,
        `${routeFile} returns a shared-cacheable Cache-Control ("${cacheControl}"). ` +
          "Routes behind the auth wall must use private/no-store.",
      ).not.toMatch(PUBLIC_CACHEABLE_PATTERN);
      expect(
        cacheControl,
        `${routeFile} must state that its responses are private and not to be stored.`,
      ).toContain("private");
      expect(cacheControl).toContain("no-store");
    },
  );
});
