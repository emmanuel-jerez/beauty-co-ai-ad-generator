import { describe, expect, it } from "vitest";

import { STORAGE_UPLOAD_AUTHORIZATION_TTL_MS } from "~/lib/storage/storage-policy";

import type { IngestedAsset } from "../AssetIngestionList.types";
import {
  CONFIRMING_POLL_INTERVAL_MS,
  ingestionPollIntervalMs,
  PROCESSING_POLL_INTERVAL_MS,
} from "./useIngestionRevalidation";

const UPLOADED_AT = "2026-08-24T14:03:09.000Z";
const NOW: number = Date.parse(UPLOADED_AT) + 1_000;

function asset(overrides: Partial<IngestedAsset>): IngestedAsset {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    filename: "reference.png",
    uploadedAt: UPLOADED_AT,
    sizeInBytes: 2048,
    processingStatus: "ready",
    rejectionReason: null,
    referenceStatus: "candidate",
    preview: null,
    ...overrides,
  };
}

function transferring(): IngestedAsset {
  return asset({ processingStatus: "uploading", sizeInBytes: null });
}

describe("ingestionPollIntervalMs", () => {
  it("stops asking once every asset is terminal and decided", () => {
    expect(
      ingestionPollIntervalMs(
        [
          asset({ processingStatus: "ready", referenceStatus: "approved" }),
          asset({ processingStatus: "ready", referenceStatus: "rejected" }),
          asset({ processingStatus: "ready", referenceStatus: "superseded" }),
          asset({ processingStatus: "rejected", rejectionReason: "bad file" }),
        ],
        NOW,
      ),
    ).toBeNull();
  });

  it("asks slowly while a ready candidate awaits a Library decision", () => {
    expect(ingestionPollIntervalMs([asset({})], NOW)).toBe(
      PROCESSING_POLL_INTERVAL_MS,
    );
  });

  it("stops asking when there is nothing to watch at all", () => {
    expect(ingestionPollIntervalMs([], NOW)).toBeNull();
  });

  // The upload callback lands seconds after the transfer, so this is the one
  // transition worth watching closely.
  it("asks quickly while a transfer is still being confirmed", () => {
    expect(
      ingestionPollIntervalMs(
        [asset({ processingStatus: "ready" }), transferring()],
        NOW,
      ),
    ).toBe(CONFIRMING_POLL_INTERVAL_MS);
  });

  // Everything past quarantine waits on the fifteen-minute dispatch cron, so
  // asking faster than this would be asking a question that cannot have moved.
  it("asks slowly while the sandbox pipeline owns the asset", () => {
    expect(
      ingestionPollIntervalMs(
        [asset({ processingStatus: "quarantined" })],
        NOW,
      ),
    ).toBe(PROCESSING_POLL_INTERVAL_MS);
    expect(
      ingestionPollIntervalMs([asset({ processingStatus: "processing" })], NOW),
    ).toBe(PROCESSING_POLL_INTERVAL_MS);
  });

  it("prefers the fast cadence when both kinds of work are in flight", () => {
    expect(
      ingestionPollIntervalMs(
        [asset({ processingStatus: "processing" }), transferring()],
        NOW,
      ),
    ).toBe(CONFIRMING_POLL_INTERVAL_MS);
  });

  // An upload that fails after the asset row exists leaves it `uploading` until
  // the hourly expiry sweep reaches it, which can be an hour or more away. Once
  // the upload grant has expired no callback can arrive, so there is nothing
  // left for the fast cadence to be waiting on — without this an open tab polls
  // every three seconds for that whole window.
  it("drops to the slow cadence once the upload grant has expired", () => {
    const expired: number =
      Date.parse(UPLOADED_AT) + STORAGE_UPLOAD_AUTHORIZATION_TTL_MS + 1;

    expect(ingestionPollIntervalMs([transferring()], expired)).toBe(
      PROCESSING_POLL_INTERVAL_MS,
    );
  });

  it("keeps the fast cadence right up to the grant's expiry", () => {
    const justInside: number =
      Date.parse(UPLOADED_AT) + STORAGE_UPLOAD_AUTHORIZATION_TTL_MS - 1;

    expect(ingestionPollIntervalMs([transferring()], justInside)).toBe(
      CONFIRMING_POLL_INTERVAL_MS,
    );
  });

  it("treats an unreadable timestamp as expired rather than as forever", () => {
    expect(
      ingestionPollIntervalMs(
        [asset({ processingStatus: "uploading", uploadedAt: "not a time" })],
        NOW,
      ),
    ).toBe(PROCESSING_POLL_INTERVAL_MS);
  });
});
