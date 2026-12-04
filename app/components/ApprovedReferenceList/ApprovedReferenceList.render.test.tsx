// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApprovedReferenceList } from "./ApprovedReferenceList";
import type { ApprovedReferenceView } from "./ApprovedReferenceList.types";

afterEach(() => {
  cleanup();
});

const reference: ApprovedReferenceView = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  filename: "product-reference.png",
  approvedAt: "2026-08-25T18:00:00.000Z",
  aiReadiness: "ready",
  sizeInBytes: 8192,
  owner: { displayName: null, email: "owner@example.com" },
  preview: null,
};

describe("approved reference list", () => {
  function renderList(
    references: readonly ApprovedReferenceView[],
    canGovern = false,
  ): ReturnType<typeof render> {
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: (): React.ReactElement => (
          <ApprovedReferenceList
            references={references}
            canGovern={canGovern}
          />
        ),
        action: () => ({ success: true }),
      },
    ]);
    return render(<Stub initialEntries={["/"]} />);
  }

  it("shows permanent references and their ownership", () => {
    renderList([reference]);

    expect(
      screen.getByText(/available to generation workspaces/u),
    ).not.toBeNull();
    expect(screen.queryByText(/arrives later in Phase 2/u)).toBeNull();
    expect(screen.getByText("product-reference.png")).not.toBeNull();
    expect(screen.getByText("owner@example.com")).not.toBeNull();
    expect(screen.getAllByText("Approved")).toHaveLength(2);
    expect(screen.getByText("8 KiB")).not.toBeNull();
    expect(screen.getByText("25 Aug 2026, 18:00 UTC")).not.toBeNull();
    expect(screen.getByText("AI enrichment ready")).not.toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("says when the governed Library is empty", () => {
    renderList([]);
    expect(
      screen.getByText("No references have been approved yet."),
    ).not.toBeNull();
  });

  it("does not invent a size for a reference without one", () => {
    renderList([{ ...reference, sizeInBytes: null }]);
    expect(screen.queryByText("Size")).toBeNull();
  });

  it("offers an authorized retry for failed enrichment", () => {
    renderList([{ ...reference, aiReadiness: "failed" }], true);

    expect(screen.getByText("AI enrichment failed")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry AI enrichment" }),
    ).not.toBeNull();
  });

  it("offers explicit removal and supersession with a required reason", () => {
    const replacement: ApprovedReferenceView = {
      ...reference,
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      filename: "current-packaging.png",
    };
    renderList([reference, replacement], true);
    const sourceTitle = screen.getByText("product-reference.png");
    const sourceCard = sourceTitle.closest("li");
    if (sourceCard === null) throw new Error("expected source reference card");
    const card = within(sourceCard);

    fireEvent.click(card.getByText("Manage reference"));
    expect(
      card.getByRole("button", { name: "Remove reference" }),
    ).not.toBeNull();
    expect(card.getByLabelText("Reason").hasAttribute("required")).toBe(true);

    fireEvent.change(card.getByLabelText("Library action"), {
      target: { value: "supersede-reference" },
    });
    expect(
      card.getByRole("button", { name: "Supersede reference" }),
    ).not.toBeNull();
    expect(card.getByLabelText("Current replacement")).not.toBeNull();
    expect(
      card.getByRole("option", {
        name: /current-packaging\.png.*owner@example\.com.*bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/u,
      }),
    ).not.toBeNull();
    expect(
      card.queryByRole("option", { name: "product-reference.png" }),
    ).toBeNull();
  });

  it("disambiguates replacement references that share a filename", () => {
    const first: ApprovedReferenceView = {
      ...reference,
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      filename: "packaging.png",
      owner: { displayName: "Avery", email: "avery@example.com" },
    };
    const second: ApprovedReferenceView = {
      ...reference,
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      filename: "packaging.png",
      owner: { displayName: "Blake", email: "blake@example.com" },
    };
    renderList([reference, first, second], true);
    const sourceCard = screen.getByText("product-reference.png").closest("li");
    if (sourceCard === null) throw new Error("expected source reference card");
    const card = within(sourceCard);

    fireEvent.click(card.getByText("Manage reference"));
    fireEvent.change(card.getByLabelText("Library action"), {
      target: { value: "supersede-reference" },
    });

    expect(
      card.getByRole("option", {
        name: /packaging\.png.*Avery.*bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/u,
      }),
    ).not.toBeNull();
    expect(
      card.getByRole("option", {
        name: /packaging\.png.*Blake.*cccccccc-cccc-4ccc-8ccc-cccccccccccc/u,
      }),
    ).not.toBeNull();
  });

  it("hides governance controls from a creator", () => {
    renderList([reference]);

    expect(screen.queryByText("Manage reference")).toBeNull();
  });

  it("polls while enrichment is pending", () => {
    vi.useFakeTimers();
    const setInterval = vi.spyOn(window, "setInterval");
    renderList([{ ...reference, aiReadiness: "pending" }]);

    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), 15_000);
    vi.useRealTimers();
  });
});
