import React from "react";
import { useRevalidator } from "react-router";

import { STORAGE_UPLOAD_AUTHORIZATION_TTL_MS } from "~/lib/storage/storage-policy";
import { TERMINAL_ASSET_PROCESSING_STATUSES } from "~/schemas/asset";

import type { IngestedAsset } from "../AssetIngestionList.types";

/**
 * How often to ask again while a transfer is still landing.
 *
 * `uploading → quarantined` is committed by Vercel's signed upload callback,
 * which arrives seconds after the browser finishes sending.
 */
export const CONFIRMING_POLL_INTERVAL_MS = 3_000;

/**
 * How often to ask again while the sandbox pipeline owns the asset.
 *
 * Deliberately far slower, because the next move is not this page's to wait
 * for: processing runs from the transactional outbox, and the scheduled
 * dispatch route claims what is due every fifteen minutes. Polling faster than
 * that would be asking a question whose answer cannot have changed.
 */
export const PROCESSING_POLL_INTERVAL_MS = 30_000;

/**
 * How often this page should re-read the server, or `null` when every asset has
 * reached a terminal state and no ready candidate awaits Library review.
 *
 * The fast cadence is bounded by the thing it is waiting for. An asset is
 * created as `uploading` before the browser talks to storage at all, so a
 * transfer that fails after that leaves a row nobody will confirm — and the
 * upload grant it was waiting on expires after
 * {@link STORAGE_UPLOAD_AUTHORIZATION_TTL_MS}, after which no callback can
 * arrive. Past that point the row is still pending, but the only thing that
 * will move it is the hourly expiry sweep, so it drops to the slow cadence with
 * everything else. Without this an abandoned upload holds an open tab at three
 * seconds for the hour or more it takes that sweep to reach it.
 *
 * An unparseable timestamp reads as expired, which is the safe direction: the
 * page asks less often rather than forever.
 */
export function ingestionPollIntervalMs(
  assets: readonly IngestedAsset[],
  now: number,
): number | null {
  let isAnyPending = false;
  for (const asset of assets) {
    const isAwaitingLibraryDecision: boolean =
      asset.processingStatus === "ready" &&
      asset.referenceStatus === "candidate";
    if (
      TERMINAL_ASSET_PROCESSING_STATUSES.includes(asset.processingStatus) &&
      !isAwaitingLibraryDecision
    ) {
      continue;
    }
    isAnyPending = true;
    if (
      asset.processingStatus === "uploading" &&
      Date.parse(asset.uploadedAt) + STORAGE_UPLOAD_AUTHORIZATION_TTL_MS > now
    ) {
      return CONFIRMING_POLL_INTERVAL_MS;
    }
  }
  return isAnyPending ? PROCESSING_POLL_INTERVAL_MS : null;
}

/**
 * Keep the list current while anything on it can still move.
 *
 * Revalidation rather than a bespoke endpoint: the loader is already the one
 * place that authorizes the read and signs the preview URLs, so asking it again
 * is the only way to refresh this page that cannot drift from how it was first
 * rendered. A ready candidate stays on the slow cadence because another
 * employee can decide it elsewhere. The interval stops once processing is
 * terminal and no candidate awaits that decision, so completed uploads do not
 * keep an open tab polling forever.
 */
export function useIngestionRevalidation(
  assets: readonly IngestedAsset[],
): void {
  const { revalidate } = useRevalidator();

  React.useEffect(() => {
    // The clock is read here rather than during render, which `react-hooks`
    // enforces and which is right for its own sake: a render is meant to be a
    // function of its props. The effect re-runs whenever fresh data arrives —
    // that is the same `assets` identity the router replaces on every
    // revalidation — so the cadence is re-decided against the current time
    // exactly when there is something new to decide it from.
    const intervalMs: number | null = ingestionPollIntervalMs(
      assets,
      Date.now(),
    );
    if (intervalMs === null) return;

    const timer = setInterval(() => {
      void revalidate();
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [assets, revalidate]);
}
