import { describe, expect, it } from "vitest";

import { readRouteRegistry } from "./routes-registry";

/**
 * The parser two guardrails depend on. Its own failure mode is the dangerous
 * one: a scan that matches nothing reports a clean boundary rather than an
 * unreadable one, so the cases below are mostly about it refusing to.
 */

const REGISTRY = `
export default [
  route("robots.txt", "routes/robots[.]txt.ts"),
  route("api/cron/sweep", "routes/api.cron.sweep.ts"),
  layout("routes/protected.tsx", [
    index("routes/home.tsx"),
    route("library", "routes/library.tsx"),
  ]),
] satisfies RouteConfig;
`;

describe("readRouteRegistry", () => {
  it("splits the registry at the protected layout block", () => {
    const registry = readRouteRegistry(REGISTRY);

    expect(registry.publicRoutes).toEqual([
      { path: "robots.txt", file: "routes/robots[.]txt.ts" },
      { path: "api/cron/sweep", file: "routes/api.cron.sweep.ts" },
    ]);
    expect(registry.protectedRoutes).toEqual([
      { path: null, file: "routes/home.tsx" },
      { path: "library", file: "routes/library.tsx" },
    ]);
  });

  it("does not read a route out of a comment", () => {
    // app/routes.ts explains the boundary in prose that quotes it, and a scan
    // that finds the explanation first mislabels the whole registry.
    const registry = readRouteRegistry(`
      // route("admin", "routes/admin.tsx") is not registered yet.
      export default [
        route("robots.txt", "routes/robots[.]txt.ts"),
        layout("routes/protected.tsx", [index("routes/home.tsx")]),
      ] satisfies RouteConfig;
    `);

    expect(registry.publicRoutes.map((route) => route.file)).toEqual([
      "routes/robots[.]txt.ts",
    ]);
  });

  it("keeps a nested block inside the protected set", () => {
    const registry = readRouteRegistry(`
      export default [
        layout("routes/protected.tsx", [
          route("library", "routes/library.tsx", [
            route(":id", "routes/library.detail.tsx"),
          ]),
        ]),
        route("robots.txt", "routes/robots[.]txt.ts"),
      ] satisfies RouteConfig;
    `);

    expect(registry.protectedRoutes.map((route) => route.file)).toEqual([
      "routes/library.tsx",
      "routes/library.detail.tsx",
    ]);
    expect(registry.publicRoutes.map((route) => route.file)).toEqual([
      "routes/robots[.]txt.ts",
    ]);
  });

  it("refuses to report a clean boundary it could not find", () => {
    expect(() =>
      readRouteRegistry(`export default [] satisfies RouteConfig;`),
    ).toThrow(/Could not find/u);
  });

  it("refuses a malformed layout block", () => {
    expect(() =>
      readRouteRegistry(
        `layout("routes/protected.tsx", [ index("routes/home.tsx")`,
      ),
    ).toThrow(/unbalanced/u);
  });

  it("refuses a layout call with no route list at all", () => {
    expect(() => readRouteRegistry(`layout("routes/protected.tsx")`)).toThrow(
      /missing/u,
    );
  });
});
