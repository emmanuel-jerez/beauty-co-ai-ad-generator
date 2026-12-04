import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  loadHomePage: vi.fn(),
}));

vi.mock("~/lib/auth/access-scopes.server", () => ({
  requireAccessAuth: mocks.requireAccessAuth,
}));
vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("./home.loader.server", () => ({
  loadHomePage: mocks.loadHomePage,
}));

const { loader } = await import("./home");

const auth: AccessAuthContext = {
  userId: "99999999-9999-4999-8999-999999999999",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  scopes: ["creator"],
  clerkUserId: "user_123",
  clerkSessionId: "sess_123",
};

function loaderArgs(): Parameters<typeof loader>[0] {
  return {
    request: new Request("https://example.com/"),
    params: {},
    url: new URL("https://example.com/"),
    pattern: "/",
    context: new RouterContextProvider(),
  };
}

describe("Home loader", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(auth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.loadHomePage.mockReset().mockResolvedValue({
      signedInAs: "Ada Lovelace",
      scopes: ["creator"],
      dashboard: {
        canCreate: true,
        canViewWorkflows: true,
        activeWorkflowCount: 0,
        failedWorkflowCount: 0,
        temporaryOutputCount: 0,
        earliestTemporaryExpiry: null,
        awaitingLibraryReviewCount: null,
        recentWorkflows: [],
      },
    });
  });

  it("loads the scope-aware dashboard from the verified session", async () => {
    await loader(loaderArgs());

    expect(mocks.requireAccessAuth).toHaveBeenCalledOnce();
    expect(mocks.loadHomePage).toHaveBeenCalledExactlyOnceWith({}, auth);
  });
});
