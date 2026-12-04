// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { RecentGenerationRuns } from "./RecentGenerationRuns";
import type { RecentGenerationRun } from "./RecentGenerationRuns.types";

afterEach(() => cleanup());

function renderRuns(rows: readonly RecentGenerationRun[]): void {
  const Stub = createRoutesStub([
    {
      path: "/tof-ad",
      Component: () => (
        <RecentGenerationRuns
          lowerLabel="top-of-funnel ad"
          rows={rows}
          runPathFor={(workflowId) => `/tof-ad/${workflowId}`}
        />
      ),
    },
  ]);
  render(<Stub initialEntries={["/tof-ad"]} />);
}

describe("recent generation runs", () => {
  it("explains an empty history and still offers the Workflow Center", async () => {
    renderRuns([]);
    expect(
      await screen.findByRole("complementary", {
        name: "Recent top-of-funnel ad runs",
      }),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "No top-of-funnel ad runs yet. Your first run will appear here.",
      ),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Open the Workflow Center" })
        .getAttribute("href"),
    ).toBe("/workflows");
  });

  it("names each run's lifecycle state in human words with a deep link", async () => {
    renderRuns([
      {
        id: "11111111-1111-4111-8111-111111111111",
        status: "cancel-requested",
        createdAt: new Date("2026-09-01T12:00:00.000Z"),
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        status: "failed",
        createdAt: new Date("2026-08-31T08:05:00.000Z"),
      },
    ]);
    const first = await screen.findByRole("link", { name: /Run 11111111/u });
    expect(first.getAttribute("href")).toBe(
      "/tof-ad/11111111-1111-4111-8111-111111111111",
    );
    expect(first.textContent).toContain("Cancelling");
    expect(first.textContent).toContain("Started 1 Sep 2026, 12:00 UTC");
    expect(screen.queryByText(/cancel-requested/u)).toBeNull();
    const second = screen.getByRole("link", { name: /Run 22222222/u });
    expect(second.textContent).toContain("Failed");
    expect(second.textContent).toContain("Started 31 Aug 2026, 08:05 UTC");
  });
});
