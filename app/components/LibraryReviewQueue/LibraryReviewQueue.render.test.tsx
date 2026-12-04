// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { LibraryReviewQueue } from "./LibraryReviewQueue";
import type { LibraryReviewCandidateView } from "./LibraryReviewQueue.types";

const candidate: LibraryReviewCandidateView = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  filename: "brand-guideline.png",
  uploadedAt: "2026-08-25T18:00:00.000Z",
  sizeInBytes: 4096,
  owner: { displayName: "Ada Lovelace", email: "ada@example.com" },
  preview: {
    url: "https://store.private.blob.vercel-storage.com/previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp?signed",
    pixelWidth: 320,
    pixelHeight: 240,
  },
};

afterEach(() => {
  cleanup();
});

function renderQueue(
  candidates: readonly LibraryReviewCandidateView[],
  isVisible = true,
  action: () => unknown = () => ({ success: true, status: "approved" }),
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/library",
      Component: (): React.ReactElement => (
        <LibraryReviewQueue candidates={candidates} isVisible={isVisible} />
      ),
      action,
    },
  ]);
  return render(<Stub initialEntries={["/library"]} />);
}

describe("Library review queue", () => {
  it("shows the safe candidate preview, ownership, and explicit decisions", () => {
    renderQueue([candidate]);

    expect(screen.getByText("brand-guideline.png")).not.toBeNull();
    expect(screen.getByText("Ada Lovelace")).not.toBeNull();
    expect(screen.getByText("4 KiB")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).not.toBeNull();
    expect(
      screen.getByAltText("Safe preview of brand-guideline.png"),
    ).not.toBeNull();
  });

  it("shows a bounded empty state", () => {
    renderQueue([]);
    expect(
      screen.getByText("No references are waiting for a decision."),
    ).not.toBeNull();
  });

  it("renders nothing for a session without review permission", () => {
    const { container } = renderQueue([candidate], false);
    expect(container.innerHTML).toBe("");
  });

  it("shows a stale-decision response beside the candidate", async () => {
    renderQueue([candidate], true, () => ({
      success: false,
      error: "This reference is no longer awaiting review.",
    }));

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByText("This reference is no longer awaiting review."),
    ).not.toBeNull();
  });

  it("does not invent a size before one is recorded", () => {
    renderQueue([{ ...candidate, sizeInBytes: null }]);
    expect(screen.queryByText("Size")).toBeNull();
  });
});
