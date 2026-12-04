// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import {
  createMemoryRouter,
  Link,
  RouterProvider,
  UNSAFE_ErrorResponseImpl,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/root";
import App, { ErrorBoundary } from "./root";

interface ClerkProviderCall {
  loaderData: unknown;
  afterSignOutUrl: unknown;
}

// Clerk is mocked here rather than configured: this suite is about the shell —
// theme, navigation progress, and what the header shows to whom. Rendering the
// real provider would need a publishable key and a network handshake, which is
// what the e2e smoke against a deployment is for.
const clerkProviderCalls = vi.hoisted<ClerkProviderCall[]>(() => []);
interface ClerkAuthState {
  isSignedIn: boolean | undefined;
}

const clerkAuthState = vi.hoisted<ClerkAuthState>(() => ({
  isSignedIn: false,
}));
const originalLocalStorageDescriptor: PropertyDescriptor | undefined =
  Object.getOwnPropertyDescriptor(window, "localStorage");

vi.mock("@clerk/react-router", () => ({
  ClerkProvider: ({
    children,
    loaderData,
    afterSignOutUrl,
  }: {
    children: React.ReactNode;
    loaderData?: unknown;
    afterSignOutUrl?: unknown;
  }) => {
    clerkProviderCalls.push({ loaderData, afterSignOutUrl });
    return children;
  },
  useAuth: () => clerkAuthState,
  UserButton: () => <button type="button">Account</button>,
}));

vi.mock("@clerk/react-router/server", () => ({
  clerkMiddleware: () => vi.fn(),
  rootAuthLoader: vi.fn(),
}));

beforeEach(() => {
  clerkProviderCalls.splice(0, clerkProviderCalls.length);
  clerkAuthState.isSignedIn = false;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
  if (originalLocalStorageDescriptor === undefined) {
    Reflect.deleteProperty(window, "localStorage");
  } else {
    Object.defineProperty(
      window,
      "localStorage",
      originalLocalStorageDescriptor,
    );
  }
});

function renderAppShell(children: {
  path?: string;
  element: React.ReactNode;
}): ReturnType<typeof render> {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <App
            loaderData={undefined}
            params={{}}
            matches={[rootRouteMatch()]}
          />
        ),
        children: [
          { index: true, element: children.element },
          { path: "workflows", element: <h1>Workflows</h1> },
          ...(children.path === undefined
            ? []
            : [
                {
                  path: children.path,
                  loader: () => pendingLoader(),
                  element: <h1>Slow route</h1>,
                },
              ]),
        ],
      },
    ],
    { initialEntries: ["/"] },
  );

  return render(<RouterProvider router={router} />);
}

describe("root application shell", () => {
  it("falls back to the system theme when local storage is unavailable", () => {
    clerkAuthState.isSignedIn = true;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: undefined,
    });

    renderAppShell({ element: <h1>Home</h1> });

    expect(screen.getByRole("heading", { name: "Home" })).not.toBeNull();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("applies a selected theme for the page when persistence is denied", () => {
    clerkAuthState.isSignedIn = true;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {
          throw new Error("storage denied");
        },
      },
    });

    renderAppShell({ element: <h1>Home</h1> });
    fireEvent.pointerDown(screen.getByRole("radio", { name: "Dark theme" }));

    expect(
      screen
        .getByRole("radio", { name: "Dark theme" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("updates the selected theme when another tab changes storage", () => {
    clerkAuthState.isSignedIn = true;
    let storedTheme = "system";
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: () => storedTheme,
        setItem: (_key: string, value: string) => {
          storedTheme = value;
        },
      },
    });

    renderAppShell({ element: <h1>Home</h1> });
    fireEvent.pointerDown(screen.getByRole("radio", { name: "Dark theme" }));
    expect(storedTheme).toBe("dark");

    storedTheme = "light";
    fireEvent(window, new StorageEvent("storage", { key: "theme-preference" }));

    expect(
      screen
        .getByRole("radio", { name: "Light theme" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps one theme option tabbable and moves selection with radio keys", () => {
    clerkAuthState.isSignedIn = true;

    renderAppShell({ element: <h1>Home</h1> });

    const light = screen.getByRole("radio", { name: "Light theme" });
    const system = screen.getByRole("radio", { name: "System theme" });
    const dark = screen.getByRole("radio", { name: "Dark theme" });

    expect(light.getAttribute("tabindex")).toBe("-1");
    expect(system.getAttribute("tabindex")).toBe("0");
    expect(dark.getAttribute("tabindex")).toBe("-1");

    system.focus();
    fireEvent.keyDown(system, { key: "ArrowRight" });

    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-checked")).toBe("true");
    expect(dark.getAttribute("tabindex")).toBe("0");
    expect(system.getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(dark, { key: "ArrowRight" });
    expect(document.activeElement).toBe(light);
    expect(light.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(light, { key: "End" });
    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(dark, { key: "Home" });
    expect(document.activeElement).toBe(light);
    expect(light.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(light, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(dark, { key: "ArrowUp" });
    expect(document.activeElement).toBe(system);
    expect(system.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(system, { key: "ArrowDown" });
    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(dark, { key: "PageDown" });
    expect(document.activeElement).toBe(dark);
    expect(dark.getAttribute("aria-checked")).toBe("true");
  });

  it("supports synthesized activation without replaying pointer selection", () => {
    clerkAuthState.isSignedIn = true;

    renderAppShell({ element: <h1>Home</h1> });

    const light = screen.getByRole("radio", { name: "Light theme" });
    const dark = screen.getByRole("radio", { name: "Dark theme" });

    fireEvent.click(dark, { detail: 0 });
    expect(dark.getAttribute("aria-checked")).toBe("true");

    fireEvent.pointerDown(light);
    fireEvent.click(light, { detail: 1 });
    expect(light.getAttribute("aria-checked")).toBe("true");
  });

  it("moves focus past the application header without changing routes", () => {
    clerkAuthState.isSignedIn = true;

    const { container } = renderAppShell({ element: <h1>Home</h1> });
    const skipLink = screen.getByRole("link", {
      name: "Skip to main content",
    });
    const mainContent = container.querySelector("#main-content");
    if (!(mainContent instanceof HTMLElement)) {
      throw new Error("The skip-link target is missing.");
    }

    skipLink.focus();
    expect(document.activeElement).toBe(skipLink);
    fireEvent.click(skipLink);

    expect(document.activeElement).toBe(mainContent);
    expect(mainContent.getAttribute("tabindex")).toBe("-1");
    expect(window.location.pathname).toBe("/");
  });

  it("shows a loading status during route navigation", () => {
    renderAppShell({
      path: "slow",
      element: <NavigateButton />,
    });

    expect(screen.queryByRole("status", { name: "Loading" })).toBeNull();

    fireEvent.click(screen.getByRole("link", { name: "Open slow route" }));

    expect(screen.getByRole("status", { name: "Loading" })).not.toBeNull();
  });

  // The sign-in page renders inside this shell, so the header has to be honest
  // there: an account menu for a visitor with no account is a dead control, and
  // the page is one Clerk-rendered card that does not want chrome around it. A
  // theme preference set earlier still applies — the boot script in root reads
  // localStorage regardless of who is signed in — it just cannot be changed from
  // the sign-in page.
  it("offers no account controls to a signed-out visitor", () => {
    renderAppShell({ element: <h1>Sign in</h1> });

    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Dark theme" })).toBeNull();
  });

  it("offers account controls once someone is signed in", () => {
    clerkAuthState.isSignedIn = true;

    renderAppShell({ element: <h1>Home</h1> });

    expect(screen.getByRole("button", { name: "Account" })).not.toBeNull();
    expect(screen.getByRole("radio", { name: "Dark theme" })).not.toBeNull();
  });

  // Every destination in the shell navigation is behind the wall, so the
  // sign-in page — which renders inside this shell — must not show it.
  it("shows no workspace navigation to a signed-out visitor", () => {
    renderAppShell({ element: <h1>Sign in</h1> });

    expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeNull();
  });

  it("navigates a signed-in person to the Workflow Center, the deliverables, and the Library", () => {
    clerkAuthState.isSignedIn = true;

    renderAppShell({ element: <h1>Home</h1> });

    const navigation = screen.getByRole("navigation", { name: "Workspace" });
    const hrefs = within(navigation)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([
      "/",
      "/workflows",
      "/advertorial",
      "/creator-brief",
      "/tof-ad",
      "/bof-ad",
      "/library",
    ]);
    // The current section is marked for assistive technology, not only by
    // colour: the shell rendered at "/", so Home is current and nothing else.
    expect(
      within(navigation)
        .getByRole("link", { name: "Home" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(navigation)
        .getByRole("link", { name: "Workflows" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it("updates the visibly marked current route after shell navigation", async () => {
    clerkAuthState.isSignedIn = true;

    renderAppShell({ element: <h1>Home</h1> });
    const navigation = screen.getByRole("navigation", { name: "Workspace" });

    fireEvent.click(
      within(navigation).getByRole("link", { name: "Workflows" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Workflows" }),
    ).not.toBeNull();
    expect(
      within(navigation)
        .getByRole("link", { name: "Workflows" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(navigation)
        .getByRole("link", { name: "Home" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  // Without the root loader's data the provider starts in a loading state and
  // the header flickers through its signed-out frame on every first paint. The
  // sign-out destination rides along on the same provider: Clerk owns that
  // navigation, and its default lands on `/`, which the wall would bounce
  // straight back to the sign-in page.
  it("hands Clerk the state the root loader resolved, and where sign-out goes", () => {
    renderAppShell({ element: <h1>Home</h1> });

    expect(clerkProviderCalls).toHaveLength(1);
    expect(clerkProviderCalls[0]).toEqual({
      loaderData: undefined,
      afterSignOutUrl: "/sign-in",
    });
  });

  it("treats an unresolved sign-in state as signed out", () => {
    clerkAuthState.isSignedIn = undefined;

    renderAppShell({ element: <h1>Home</h1> });

    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
  });
});

// The auth wall denies with a 403 whose body is the sentence explaining what is
// missing. If the boundary drops that body, every denial reads as a bare
// "Error" and the person has nothing to act on.
describe("root error boundary", () => {
  function renderRouteError(
    status: number,
    statusText: string,
    data: unknown,
  ): void {
    render(
      <ErrorBoundary
        error={new UNSAFE_ErrorResponseImpl(status, statusText, data)}
        loaderData={undefined}
        actionData={undefined}
        params={{}}
      />,
    );
  }

  it("shows the explanation a denied response carried", () => {
    renderRouteError(
      403,
      "Forbidden",
      "This account has not been granted access to this workspace yet.",
    );

    expect(
      screen.getByText(/has not been granted access to this workspace/, {
        exact: false,
      }),
    ).not.toBeNull();
  });

  it("falls back to the status text when a response carried no message", () => {
    renderRouteError(403, "Forbidden", null);

    expect(screen.getByText("Forbidden")).not.toBeNull();
  });

  it("keeps the not-found page generic", () => {
    renderRouteError(404, "Not Found", "some internal detail");

    expect(screen.getByRole("heading", { name: "404" })).not.toBeNull();
    expect(screen.queryByText("some internal detail")).toBeNull();
  });
});

function NavigateButton() {
  return <Link to="/slow">Open slow route</Link>;
}

function rootRouteMatch(): Route.ComponentProps["matches"][0] {
  return {
    id: "root",
    params: {},
    pathname: "/",
    data: undefined,
    loaderData: undefined,
    handle: undefined,
  };
}

function pendingLoader(): Promise<never> {
  return new Promise(() => undefined);
}
