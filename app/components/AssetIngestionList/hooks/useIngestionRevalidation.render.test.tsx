// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub, useLoaderData } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_UPLOAD_AUTHORIZATION_TTL_MS } from "~/lib/storage/storage-policy";

import { AssetIngestionList } from "../AssetIngestionList";
import type { IngestedAsset } from "../AssetIngestionList.types";
import {
  CONFIRMING_POLL_INTERVAL_MS,
  PROCESSING_POLL_INTERVAL_MS,
} from "./useIngestionRevalidation";

/**
 * The wiring, not the arithmetic.
 *
 * `useIngestionRevalidation.test.ts` proves which interval the page should ask
 * at. This proves the page actually asks at it, and — the part that matters —
 * that it re-decides when fresh data arrives. The bound on the fast cadence
 * only exists because the effect re-reads the clock each time the router
 * replaces the asset list; narrowing that dependency, or memoizing the list
 * upstream, would restore an open tab polling every three seconds forever with
 * every other test in this directory still green.
 */

const UPLOADED_AT = "2026-08-24T14:03:09.000Z";

function transferring(): IngestedAsset {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    filename: "reference.png",
    uploadedAt: UPLOADED_AT,
    sizeInBytes: null,
    processingStatus: "uploading",
    rejectionReason: null,
    referenceStatus: "none",
    preview: null,
  };
}

function readyCandidate(isApproved: boolean): IngestedAsset {
  return {
    ...transferring(),
    sizeInBytes: 2048,
    processingStatus: "ready",
    referenceStatus: isApproved ? "approved" : "candidate",
  };
}

let loaderCalls = 0;

function renderWatchedList(): void {
  const Stub = createRoutesStub([
    {
      path: "/",
      // A fresh array every time, because that identity is what tells the hook
      // there is something new to decide from — exactly what the real router
      // does when a revalidation returns.
      loader: (): IngestedAsset[] => {
        loaderCalls += 1;
        return [transferring()];
      },
      Component: (): React.ReactElement => (
        <AssetIngestionList assets={useLoaderData<IngestedAsset[]>()} />
      ),
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
}

function renderDecisionList(isApproved: () => boolean): void {
  const Stub = createRoutesStub([
    {
      path: "/",
      loader: (): IngestedAsset[] => {
        loaderCalls += 1;
        return [readyCandidate(isApproved())];
      },
      Component: (): React.ReactElement => (
        <AssetIngestionList assets={useLoaderData<IngestedAsset[]>()} />
      ),
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
}

async function advance(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

beforeEach(() => {
  loaderCalls = 0;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(UPLOADED_AT));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("keeping the ingestion list current", () => {
  it("asks again on the fast cadence while the upload grant is open", async () => {
    renderWatchedList();
    await advance(0);
    const afterMount: number = loaderCalls;

    await advance(CONFIRMING_POLL_INTERVAL_MS);

    expect(loaderCalls).toBe(afterMount + 1);
  });

  it("widens to the slow cadence once the grant lapses under it", async () => {
    renderWatchedList();
    await advance(0);

    // Run out the grant at the fast cadence, so the last revalidation inside it
    // is what hands the hook a fresh list to re-decide from.
    await advance(STORAGE_UPLOAD_AUTHORIZATION_TTL_MS);
    const afterExpiry: number = loaderCalls;

    // The old cadence would have asked several more times in this window.
    await advance(CONFIRMING_POLL_INTERVAL_MS * 3);
    expect(loaderCalls).toBe(afterExpiry);

    await advance(PROCESSING_POLL_INTERVAL_MS);
    expect(loaderCalls).toBe(afterExpiry + 1);
  });

  it("refreshes an external Library decision and then stops asking", async () => {
    let isApproved = false;
    renderDecisionList(() => isApproved);
    await advance(0);

    expect(
      screen.getByLabelText("Overall status: Awaiting review"),
    ).not.toBeNull();

    isApproved = true;
    await advance(PROCESSING_POLL_INTERVAL_MS);

    expect(screen.getByLabelText("Overall status: Approved")).not.toBeNull();
    expect(
      screen.getByText("Validated and approved. Available in the Library."),
    ).not.toBeNull();

    const afterDecision: number = loaderCalls;
    await advance(PROCESSING_POLL_INTERVAL_MS);
    expect(loaderCalls).toBe(afterDecision);
  });
});
