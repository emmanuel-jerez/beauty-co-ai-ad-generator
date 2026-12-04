import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type { BlobGateway } from "~/lib/storage/storage.types";

const mocks = vi.hoisted(() => ({
  dispatchOutboxBatch: vi.fn(),
  createOutboxDao: vi.fn(),
  createAssetProcessingDao: vi.fn(),
  assetProcessingConsumer: vi.fn(),
  sandboxServiceLayer: vi.fn(),
}));

vi.mock("~/lib/outbox/dispatcher.server", () => ({
  dispatchOutboxBatch: mocks.dispatchOutboxBatch,
}));
vi.mock("~/lib/db/client.server", () => ({ getDatabase: vi.fn(() => ({})) }));
vi.mock("~/lib/outbox/outbox.server", () => ({
  createOutboxDao: mocks.createOutboxDao,
}));
vi.mock("~/lib/processing/asset-processing.server", () => ({
  createAssetProcessingDao: mocks.createAssetProcessingDao,
}));
vi.mock("~/lib/processing/processing-consumer.server", () => ({
  assetProcessingConsumer: mocks.assetProcessingConsumer,
}));
vi.mock("~/lib/processing/sandbox.server", () => ({
  sandboxServiceLayer: mocks.sandboxServiceLayer,
}));

const { dispatchImmediateAssetProcessing } =
  await import("./api.storage.uploads.handle.processing.server");
const { getDatabase } = await import("~/lib/db/client.server");
const { IMMEDIATE_ASSET_PROCESSING_POLICY } =
  await import("./api.storage.uploads.handle.policy");

const NOW = new Date("2026-08-26T12:00:00.000Z");

function blobGateway(): BlobGateway {
  return {
    issueUploadToken: vi.fn(),
    createReadGrant: vi.fn(),
    head: vi.fn(),
    headIfExists: vi.fn(),
    delete: vi.fn(),
    readBytes: vi.fn(),
    writeBytes: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createOutboxDao.mockReturnValue("outbox-dao");
  mocks.createAssetProcessingDao.mockReturnValue("processing-dao");
  mocks.assetProcessingConsumer.mockReturnValue("processing-consumer");
  mocks.sandboxServiceLayer.mockReturnValue("live-sandbox");
  mocks.dispatchOutboxBatch.mockResolvedValue({
    claimed: 1,
    dispatched: 1,
    retried: 0,
    failed: 0,
  });
});

describe("immediate asset processing", () => {
  it("claims one processing event with request-scoped storage dependencies", async () => {
    const database = getDatabase();
    const blob = blobGateway();
    const policy: StoragePolicy = {
      allowedContentTypes: ["image/png"],
      maximumUploadSizeInBytes: 1024,
      quarantineTtlMs: 86_400_000,
    };

    const summary = await dispatchImmediateAssetProcessing({
      database,
      blob,
      policy,
      now: NOW,
    });

    expect(mocks.createOutboxDao).toHaveBeenCalledWith(database);
    expect(mocks.createAssetProcessingDao).toHaveBeenCalledWith(database);
    expect(mocks.assetProcessingConsumer).toHaveBeenCalledWith({
      dao: "processing-dao",
      blob,
      sandbox: "live-sandbox",
      allowedContentTypes: policy.allowedContentTypes,
      maximumOriginalBytes: policy.maximumUploadSizeInBytes,
    });
    expect(mocks.dispatchOutboxBatch).toHaveBeenCalledWith("outbox-dao", {
      ...IMMEDIATE_ASSET_PROCESSING_POLICY.dispatch,
      now: NOW,
      consumer: "processing-consumer",
    });
    expect(IMMEDIATE_ASSET_PROCESSING_POLICY.dispatch.claimLimit).toBe(1);
    expect(summary).toEqual({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      failed: 0,
    });
    expect(mocks.sandboxServiceLayer).toHaveBeenCalledOnce();
  });
});
