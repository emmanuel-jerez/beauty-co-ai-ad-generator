import type { Database } from "~/lib/db/client.server";
import { dispatchOutboxBatch } from "~/lib/outbox/dispatcher.server";
import { createOutboxDao } from "~/lib/outbox/outbox.server";
import type { OutboxDispatchSummary } from "~/lib/outbox/outbox.types";
import { createAssetProcessingDao } from "~/lib/processing/asset-processing.server";
import { assetProcessingConsumer } from "~/lib/processing/processing-consumer.server";
import { sandboxServiceLayer } from "~/lib/processing/sandbox.server";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type { BlobGateway } from "~/lib/storage/storage.types";

import { IMMEDIATE_ASSET_PROCESSING_POLICY } from "./api.storage.uploads.handle.policy";

export interface ImmediateAssetProcessingDeps {
  readonly database: Database;
  readonly blob: BlobGateway;
  readonly policy: StoragePolicy;
  readonly now?: Date;
}

/**
 * Claim and process at most one asset after a signed upload callback commits.
 *
 * This is deliberately dispatch-only. Reconciliation stays in the scheduled
 * route, whose stale-claim threshold and batch budget are different work from
 * making a newly queued upload feel immediate.
 */
export async function dispatchImmediateAssetProcessing(
  deps: ImmediateAssetProcessingDeps,
): Promise<OutboxDispatchSummary> {
  return dispatchOutboxBatch(createOutboxDao(deps.database), {
    ...IMMEDIATE_ASSET_PROCESSING_POLICY.dispatch,
    now: deps.now ?? new Date(),
    consumer: assetProcessingConsumer({
      dao: createAssetProcessingDao(deps.database),
      blob: deps.blob,
      sandbox: sandboxServiceLayer(),
      allowedContentTypes: deps.policy.allowedContentTypes,
      maximumOriginalBytes: deps.policy.maximumUploadSizeInBytes,
    }),
  });
}
