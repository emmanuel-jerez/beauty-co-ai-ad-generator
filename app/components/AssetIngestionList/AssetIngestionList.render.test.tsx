// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { ASSET_PROCESSING_STATUSES } from "~/schemas/asset";

import { AssetIngestionList } from "./AssetIngestionList";
import type { IngestedAsset } from "./AssetIngestionList.types";

afterEach(() => {
  cleanup();
});

function asset(overrides: Partial<IngestedAsset>): IngestedAsset {
  return {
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
    ...overrides,
  };
}

/**
 * The list keeps itself current through `useRevalidator`, which needs a data
 * router above it. A stub route is the smallest one that exists.
 */
function renderList(
  assets: readonly IngestedAsset[],
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: (): React.ReactElement => (
        <AssetIngestionList assets={assets} />
      ),
    },
  ]);
  return render(<Stub initialEntries={["/"]} />);
}

describe("asset ingestion list", () => {
  it("says there is nothing yet rather than showing an empty grid", () => {
    renderList([]);

    expect(screen.getByText(/Nothing uploaded yet/u)).not.toBeNull();
  });

  it("reports an asset's state, size, and standing with the Library", () => {
    renderList([asset({})]);

    expect(screen.getByText("hero.png")).not.toBeNull();
    expect(
      screen.getByLabelText("Overall status: Awaiting review"),
    ).not.toBeNull();
    expect(screen.getByText("Ready")).not.toBeNull();
    expect(screen.getByText("4 KiB")).not.toBeNull();
    expect(screen.getByText("24 Aug 2026, 14:03 UTC")).not.toBeNull();
    expect(
      screen.getByText(
        "Validated with a safe preview. Awaiting a Library decision.",
      ),
    ).not.toBeNull();
    expect(
      screen.getByText(/separate Library decision: approved or declined/u),
    ).not.toBeNull();
  });

  // Product brief §10 names the states the UI has to expose. This asserts the
  // whole vocabulary renders, not just the states a happy path passes through.
  it("has a rendering for every processing state", () => {
    renderList(
      ASSET_PROCESSING_STATUSES.map((status, index) =>
        asset({
          id: `asset-${String(index)}`,
          processingStatus: status,
          referenceStatus: status === "ready" ? "candidate" : "none",
          rejectionReason: status === "rejected" ? "Unreadable file." : null,
          preview: status === "ready" ? asset({}).preview : null,
        }),
      ),
    );

    for (const label of [
      "Uploading",
      "Quarantined",
      "Processing",
      "Awaiting review",
      "File rejected",
    ]) {
      expect(screen.getByLabelText(`Overall status: ${label}`)).not.toBeNull();
    }
  });

  it.each([
    [
      "candidate",
      "Awaiting review",
      "Validated with a safe preview. Awaiting a Library decision.",
    ],
    [
      "approved",
      "Approved",
      "Validated and approved. Available in the Library.",
    ],
    ["rejected", "Declined", "Validated, then declined for the Library."],
    [
      "superseded",
      "Superseded",
      "Replaced by a newer approved Library reference.",
    ],
  ] as const)(
    "keeps the %s Library outcome and description synchronized",
    (referenceStatus, label, explanation) => {
      renderList([asset({ referenceStatus })]);

      expect(screen.getByLabelText(`Overall status: ${label}`)).not.toBeNull();
      expect(screen.getByText(explanation)).not.toBeNull();
      expect(screen.getByText("Ready")).not.toBeNull();
    },
  );

  it.each([
    "The upload was never completed before its authorization expired.",
    "The quarantine window expired before processing completed.",
  ])(
    "keeps an expired upload's rejection summary consistent with: %s",
    (rejectionReason) => {
      renderList([
        asset({
          processingStatus: "rejected",
          referenceStatus: "none",
          rejectionReason,
          preview: null,
        }),
      ]);

      expect(
        screen.getByLabelText("Overall status: File rejected"),
      ).not.toBeNull();
      expect(
        screen.getByText(
          "This file was rejected before it could be offered for review.",
        ),
      ).not.toBeNull();
      expect(screen.getByText(rejectionReason)).not.toBeNull();
    },
  );

  // Invariant 8: the only image on this page is a raster the sandbox
  // re-encoded, reached through a short-lived URL for that exact pathname.
  it("renders the safe derivative it was given", () => {
    renderList([asset({})]);

    const image = screen.getByAltText("Safe preview of hero.png");

    expect(image.getAttribute("src")).toContain(
      "/previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp",
    );
    expect(image.getAttribute("loading")).toBe("lazy");
  });

  // The other half of invariant 8, and the one worth a test: with no derivative
  // there is nothing safe to show, so the card shows no image at all rather
  // than falling back to the original an uploader supplied.
  it("renders no image at all for an asset with no derivative", () => {
    const { container } = renderList([
      asset({ processingStatus: "quarantined", preview: null }),
    ]);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(screen.getByText("No preview yet.")).not.toBeNull();
    expect(screen.getByText(/Held untrusted/u)).not.toBeNull();
  });

  it("shows the recorded reason a file was refused", () => {
    renderList([
      asset({
        processingStatus: "rejected",
        referenceStatus: "none",
        rejectionReason: "The file's declared type is not its real type.",
        preview: null,
      }),
    ]);

    expect(
      screen.getByText("The file's declared type is not its real type."),
    ).not.toBeNull();
  });

  it("omits the size of an asset whose upload has not been measured", () => {
    renderList([
      asset({
        processingStatus: "uploading",
        referenceStatus: "none",
        sizeInBytes: null,
        preview: null,
      }),
    ]);

    expect(screen.queryByText("Size")).toBeNull();
  });
});
