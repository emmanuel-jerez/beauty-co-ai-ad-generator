// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import type { Route } from "./+types/home";
import Home, { headers } from "./home";
import type { HomeDashboardData, HomeLoaderData } from "./home.types";

afterEach(() => {
  cleanup();
});

const emptyDashboard: HomeDashboardData = {
  canCreate: true,
  canViewWorkflows: true,
  activeWorkflowCount: 0,
  failedWorkflowCount: 0,
  temporaryOutputCount: 0,
  earliestTemporaryExpiry: null,
  awaitingLibraryReviewCount: null,
  recentWorkflows: [],
};

const access: HomeLoaderData = {
  signedInAs: "Ada Lovelace",
  scopes: ["creator"],
  dashboard: emptyDashboard,
};

function routeProps(loaderData: HomeLoaderData): Route.ComponentProps {
  return {
    loaderData,
    params: {},
    matches: [
      {
        id: "root",
        params: {},
        pathname: "/",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/protected",
        params: {},
        pathname: "/",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/home",
        params: {},
        pathname: "/",
        data: loaderData,
        loaderData,
        handle: undefined,
      },
    ],
  };
}

function renderHome(loaderData: HomeLoaderData): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: (): React.ReactElement => <Home {...routeProps(loaderData)} />,
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

describe("home route", () => {
  it("makes an empty creator workspace actionable", () => {
    renderHome(access);

    expect(
      screen.getByRole("heading", { name: "Needs your attention" }),
    ).not.toBeNull();
    expect(
      screen.getByText("Nothing needs attention right now."),
    ).not.toBeNull();
    expect(
      screen.getByText("New runs will appear here when they need action."),
    ).not.toBeNull();
    expect(screen.queryByText(/Library review requests/u)).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Start new creative" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Generate advertorial" })
        .getAttribute("href"),
    ).toBe("/advertorial");
    expect(
      screen
        .getByRole("link", { name: "Generate creator brief" })
        .getAttribute("href"),
    ).toBe("/creator-brief");
    expect(
      screen
        .getByRole("link", { name: "Generate top-of-funnel ad" })
        .getAttribute("href"),
    ).toBe("/tof-ad");
    expect(
      screen
        .getByRole("link", { name: "Generate bottom-of-funnel ad" })
        .getAttribute("href"),
    ).toBe("/bof-ad");
  });

  it("prioritizes current runs, failures, expiry, and recent work", () => {
    const runId = "11111111-1111-4111-8111-111111111111";
    renderHome({
      ...access,
      dashboard: {
        ...emptyDashboard,
        activeWorkflowCount: 2,
        failedWorkflowCount: 1,
        temporaryOutputCount: 3,
        earliestTemporaryExpiry: "2026-09-20T12:00:00.000Z",
        recentWorkflows: [
          {
            id: runId,
            deliverableLabel: "Advertorial",
            statusLabel: "Running",
            startedAt: "2026-09-02T12:00:00.000Z",
            href: `/advertorial/${runId}`,
          },
        ],
      },
    });

    const attention = screen
      .getByRole("heading", { name: "Needs your attention" })
      .closest("section");
    if (attention === null) throw new Error("expected attention section");
    expect(within(attention).getByText("2")).not.toBeNull();
    expect(within(attention).getByText("active runs")).not.toBeNull();
    expect(within(attention).getByText("1")).not.toBeNull();
    expect(within(attention).getByText("failed run")).not.toBeNull();
    expect(
      within(attention).getByText(/Earliest expiry 20 Sep 2026, 12:00 UTC/u),
    ).not.toBeNull();

    const recent = screen.getByRole("list");
    expect(within(recent).getByText("Advertorial")).not.toBeNull();
    expect(within(recent).getByText("Running")).not.toBeNull();
    expect(recent.textContent).not.toContain(runId);
    expect(within(recent).getByRole("link").getAttribute("href")).toBe(
      `/advertorial/${runId}`,
    );
    expect(
      screen
        .getByRole("link", { name: "View all workflows" })
        .getAttribute("href"),
    ).toBe("/workflows");
  });

  it("shows Library review work only to an authorized reviewer", () => {
    renderHome({
      signedInAs: "Grace Hopper",
      scopes: ["reviewer"],
      dashboard: {
        ...emptyDashboard,
        canCreate: false,
        canViewWorkflows: false,
        awaitingLibraryReviewCount: 2,
      },
    });

    expect(
      screen
        .getByText("references awaiting review")
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("/library#library-review-heading");
    expect(screen.queryByText("Recent workflows")).toBeNull();
    expect(screen.queryByText("Start new creative")).toBeNull();
    expect(screen.queryByText("active runs")).toBeNull();
  });

  it("keeps review state absent for an unauthorized creator", () => {
    renderHome(access);

    expect(screen.queryByText(/awaiting review/u)).toBeNull();
  });

  it("links to the reference library without exposing raw scope values", () => {
    renderHome(access);

    expect(
      screen
        .getByRole("link", { name: "Open the reference library" })
        .getAttribute("href"),
    ).toBe("/library");
    expect(screen.getByText("Ada Lovelace")).not.toBeNull();
    expect(screen.queryByText("creator")).toBeNull();
  });

  it("does not direct ordinary work to the legacy editor or future journeys", () => {
    const { container } = renderHome(access);

    expect(container.querySelector('a[href="/generation"]')).toBeNull();
    expect(screen.queryByText(/Full Journeys/u)).toBeNull();
  });

  it("never allows shared caching of workspace pages", () => {
    const routeHeaders = headers({
      loaderHeaders: new Headers(),
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    });

    expect(routeHeaders["Cache-Control"]).toBe("private, no-store");
  });
});
