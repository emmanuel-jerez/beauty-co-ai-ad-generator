import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";

/**
 * The layout is three lines of wiring holding up the whole auth boundary, so
 * each of the three is asserted: the wall runs *before* anything downstream, its
 * answer is put where loaders read it, and a denial is not swallowed on the way
 * out.
 *
 * The wall itself is mocked here — its own behavior is covered in
 * `app/lib/auth/access-scopes.server.test.ts`. What cannot be seen from there is
 * whether this layout actually calls it.
 */
const mocks = vi.hoisted(() => ({ requireAccess: vi.fn() }));

vi.mock("~/lib/auth/access-scopes.server", async () => {
  const actual = await import("~/lib/auth/access-scopes.server");
  return {
    accessAuthContext: actual.accessAuthContext,
    requireAccess: mocks.requireAccess,
  };
});

const { accessAuthContext } = await import("~/lib/auth/access-scopes.server");
const { headers, middleware } = await import("./protected");

const auth: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  scopes: ["creator"],
  clerkUserId: "user_123",
  clerkSessionId: "sess_123",
};

function middlewareArgs(
  context: RouterContextProvider,
): Parameters<(typeof middleware)[0]>[0] {
  return {
    request: new Request("https://example.com/"),
    params: {},
    url: new URL("https://example.com/"),
    pattern: "/",
    context,
  };
}

function runMiddleware(
  context: RouterContextProvider,
  next: () => Promise<Response>,
): Promise<Response | void> {
  const wall = middleware[0];
  if (wall === undefined) throw new Error("the layout exports no middleware");
  return Promise.resolve(wall(middlewareArgs(context), next));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAccess.mockResolvedValue(auth);
});

describe("protected layout", () => {
  it("puts the authorization context where loaders read it", async () => {
    const context = new RouterContextProvider();

    await runMiddleware(context, () => Promise.resolve(new Response("ok")));

    expect(context.get(accessAuthContext)).toEqual(auth);
  });

  it("checks the wall before anything downstream runs", async () => {
    const order: string[] = [];
    mocks.requireAccess.mockImplementation(() => {
      order.push("wall");
      return Promise.resolve(auth);
    });

    await runMiddleware(new RouterContextProvider(), () => {
      order.push("downstream");
      return Promise.resolve(new Response("ok"));
    });

    expect(order).toEqual(["wall", "downstream"]);
  });

  it("lets a denial through instead of serving the route", async () => {
    const denial = new Response("has not been granted access", { status: 403 });
    mocks.requireAccess.mockRejectedValue(denial);
    let downstreamRan = false;

    await expect(
      runMiddleware(new RouterContextProvider(), () => {
        downstreamRan = true;
        return Promise.resolve(new Response("ok"));
      }),
    ).rejects.toBe(denial);

    expect(downstreamRan).toBe(false);
  });

  it("keeps the layout's own responses out of shared caches", () => {
    const routeHeaders = headers({
      loaderHeaders: new Headers(),
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    });

    expect(routeHeaders["Cache-Control"]).toBe("private, no-store");
  });
});
