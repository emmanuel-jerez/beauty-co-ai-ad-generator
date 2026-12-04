// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/library";
import type { LibraryLoaderData } from "./library.types";

// The page composes the upload panel, and the panel's transport talks to the
// storage boundary. This test never drives an upload — the panel's own suite
// does — so the seam is replaced rather than loaded, which is what keeps a
// page-composition test from depending on a network client at all.
vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: vi.fn(),
}));

const { default: Library, headers } = await import("./library");

afterEach(() => {
  cleanup();
});

const data: LibraryLoaderData = {
  assets: [
    {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      filename: "hero.png",
      uploadedAt: "2026-08-24T14:03:09.000Z",
      sizeInBytes: 4096,
      processingStatus: "ready",
      rejectionReason: null,
      referenceStatus: "candidate",
      preview: {
        url: "https://store.private.blob.vercel-storage.com/previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp?signed",
        pixelWidth: 320,
        pixelHeight: 240,
      },
    },
  ],
  approvedReferences: [
    {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      filename: "approved-reference.png",
      approvedAt: "2026-08-25T12:00:00.000Z",
      aiReadiness: "failed",
      sizeInBytes: 8192,
      owner: { displayName: "Grace Hopper", email: "grace@example.com" },
      preview: null,
    },
  ],
  review: {
    canReview: true,
    candidates: [
      {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        filename: "candidate-reference.png",
        uploadedAt: "2026-08-25T13:00:00.000Z",
        sizeInBytes: 4096,
        owner: { displayName: null, email: "owner@example.com" },
        preview: null,
      },
    ],
  },
  upload: {
    allowedContentTypes: ["image/png", "image/webp"],
    maximumSizeInBytes: 25 * 1024 * 1024,
  },
};

/**
 * Only `loaderData` is read, so the match chain is the minimum the generated
 * route types require — root, the protected layout, and this route.
 */
function routeProps(loaderData: LibraryLoaderData): Route.ComponentProps {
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
        id: "routes/library",
        params: {},
        pathname: "/library",
        data: loaderData,
        loaderData,
        handle: undefined,
      },
    ],
  };
}

function renderLibrary(
  loaderData: LibraryLoaderData,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/library",
      Component: (): React.ReactElement => (
        <Library {...routeProps(loaderData)} />
      ),
      action: () => ({ success: true, status: "approved" }),
    },
  ]);
  return render(<Stub initialEntries={["/library"]} />);
}

describe("reference library page", () => {
  it("composes the governed Library, review queue, upload panel, and ingestion list", () => {
    renderLibrary(data);

    expect(
      screen.getByRole("heading", { name: "Reference library", level: 1 }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Approved references", level: 2 }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Awaiting review", level: 2 }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Add references", level: 2 }),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Your uploads", level: 2 }),
    ).not.toBeNull();
    expect(screen.getByText("hero.png")).not.toBeNull();
    expect(screen.getByText("approved-reference.png")).not.toBeNull();
    expect(screen.getByText("candidate-reference.png")).not.toBeNull();
  });

  it("hands the picker the deployment's own limits", () => {
    renderLibrary(data);

    expect(screen.getByText(/PNG and WebP/u)).not.toBeNull();
    expect(screen.getByText(/up to 25 MiB each/u)).not.toBeNull();
  });

  it("never allows shared caching of the page", () => {
    const routeHeaders = headers({
      loaderHeaders: new Headers(),
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    });

    expect(routeHeaders["Cache-Control"]).toBe("private, no-store");
  });
});
