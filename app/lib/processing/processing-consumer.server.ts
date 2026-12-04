import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { OutboxEvent } from "~/lib/db/db.types";
import { OutboxConsumerError } from "~/lib/outbox/outbox-errors.server";
import type { OutboxConsumer } from "~/lib/outbox/outbox.types";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { assetProcessingRequestedPayloadSchema } from "~/schemas/asset";
import type { StorageContentType } from "~/schemas/storage";

import {
  AssetProcessingBlobService,
  AssetProcessingDaoService,
  assetProcessingServicesLayer,
} from "./asset-processing-services.server";
import { processAssetEffect } from "./process-asset.server";
import { ASSET_PROCESSING_TIMEOUT_MS } from "./processing-policy";
import {
  SandboxLifecycleError,
  type AssetProcessingError,
} from "./processing-errors.server";
import { SandboxService, sandboxServiceLayer } from "./sandbox.server";
import type {
  AssetProcessingDao,
  AssetProcessingOutcome,
} from "./processing.types";

/**
 * The outbox consumer for `asset.processing.requested`.
 *
 * This is where the durable layer and the in-process one meet, and the division
 * of labour is the important part. The outbox owns whether the work is attempted
 * again, how many times, and when it is given up on; this function owns one
 * attempt, bounded by a deadline it will not exceed, and reports back in the one
 * vocabulary the dispatcher understands. It never sleeps, never waits for a
 * future retry, and never marks an event dispatched for work it did not finish.
 *
 * A rejected upload reports success. The event asked for the asset to be
 * processed, the asset was processed, and the answer was no — with the reason
 * recorded on the row (invariant 3). Failing the event instead would retry a
 * decision that will not change and eventually park a permanent state as an
 * unresolved error.
 */

export interface AssetProcessingConsumerOptions {
  readonly dao: AssetProcessingDao;
  readonly blob: BlobGateway;
  /** Supplied so tests can bind a deterministic sandbox instead of a live one. */
  readonly sandbox: Layer.Layer<SandboxService>;
  readonly allowedContentTypes: readonly StorageContentType[];
  readonly maximumOriginalBytes: number;
  readonly timeoutMs?: number;
  readonly inProcessProviderRetries?: number;
}

export function assetProcessingConsumer(
  options: AssetProcessingConsumerOptions,
): OutboxConsumer {
  const layer: Layer.Layer<
    AssetProcessingDaoService | AssetProcessingBlobService | SandboxService
  > = Layer.merge(
    assetProcessingServicesLayer(options.dao, options.blob),
    options.sandbox,
  );

  const consume: OutboxConsumer = Effect.fn("processing.consumeRequestedAsset")(
    function* (event: OutboxEvent) {
      const payload = assetProcessingRequestedPayloadSchema.safeParse(
        event.payload,
      );
      if (!payload.success) {
        // Nothing about a payload this application wrote itself can be fixed by
        // trying again, and the payload is deliberately not echoed: an outbox
        // row's contents can name assets and people.
        return yield* Effect.fail(
          consumerFailure(
            event,
            "invariant",
            "The processing event does not carry a readable asset reference.",
          ),
        );
      }

      const outcome: AssetProcessingOutcome = yield* processAssetEffect({
        assetId: payload.data.assetId,
        maximumOriginalBytes: options.maximumOriginalBytes,
        allowedContentTypes: options.allowedContentTypes,
        ...(options.inProcessProviderRetries === undefined
          ? {}
          : { inProcessProviderRetries: options.inProcessProviderRetries }),
      }).pipe(
        Effect.provide(layer),
        Effect.timeoutFail({
          duration: options.timeoutMs ?? ASSET_PROCESSING_TIMEOUT_MS,
          onTimeout: () =>
            new SandboxLifecycleError({
              classification: "transient",
              operation: "deadline",
              assetId: payload.data.assetId,
              message:
                "Processing did not finish inside the time one invocation may spend on an asset.",
            }),
        }),
        Effect.mapError((error: AssetProcessingError) =>
          consumerFailure(event, error.classification, error.message),
        ),
      );

      yield* Effect.logInfo(describeOutcome(event, outcome));
    },
  );

  return consume;
}

/**
 * The consumer the scheduled dispatch route installs.
 *
 * Storage is resolved when an asset event is actually claimed, not when the
 * route builds this. Two reasons, and the second is the one that matters. The
 * Blob store's OIDC token is request-scoped and rotated, so the latest place to
 * read it is the right place. And the dispatch sweep handles every event type in
 * the queue: reading a storage variable up front would mean a deployment missing
 * one could no longer dispatch anything at all, which is a failure this consumer
 * has no business causing for its neighbours.
 *
 * A storage configuration this route cannot read is reported as terminal. It is
 * a deployment mistake rather than a bad moment, so spending the event's whole
 * attempt budget rediscovering it would only delay telling somebody. The
 * underlying diagnosis — which variable, and what was expected of it — goes to
 * the log; what is persisted on the event is the fixed sentence below.
 */
export function assetProcessingOutboxConsumer(input: {
  readonly dao: AssetProcessingDao;
}): OutboxConsumer {
  const dao: AssetProcessingDao = input.dao;
  const sandbox: Layer.Layer<SandboxService> = sandboxServiceLayer();

  const consume: OutboxConsumer = Effect.fn("processing.resolveOutboxConsumer")(
    (event: OutboxEvent) =>
      Effect.suspend(() => {
        let blob: BlobGateway;
        let policy: StoragePolicy;
        try {
          policy = getStoragePolicy();
          blob = createBlobGateway(getBlobOidcCredentials());
        } catch (error: unknown) {
          // Authored from literals in `app/lib/env/`, so it names variables and
          // expected shapes and never a value — safe to log, and the only place
          // the specifics appear.
          return Effect.logError(
            `[processing] storage is not configured for asset processing: ${error instanceof Error ? error.message : String(error)}`,
          ).pipe(
            Effect.zipRight(
              Effect.fail(
                consumerFailure(
                  event,
                  "terminal",
                  "Asset processing cannot reach private storage on this deployment.",
                ),
              ),
            ),
          );
        }

        return assetProcessingConsumer({
          dao,
          blob,
          sandbox,
          allowedContentTypes: policy.allowedContentTypes,
          maximumOriginalBytes: policy.maximumUploadSizeInBytes,
        })(event);
      }),
  );

  return consume;
}

function consumerFailure(
  event: OutboxEvent,
  classification: OutboxConsumerError["classification"],
  message: string,
): OutboxConsumerError {
  return new OutboxConsumerError({
    classification,
    eventId: event.id,
    eventType: event.eventType,
    message,
  });
}

/**
 * One line per asset, and identifiers only.
 *
 * A state transition and the ids either side of it are what an operator needs
 * from a cron log; the filename, the rejection sentence, and anything the
 * decoder saw are not, and Vercel's log retention is not where they belong
 * (§19.2).
 */
function describeOutcome(
  event: OutboxEvent,
  outcome: AssetProcessingOutcome,
): string {
  const suffix: string =
    outcome.status === "ready"
      ? `derivatives=${String(outcome.derivatives)}`
      : outcome.status === "rejected"
        ? `reason=${outcome.reasonKey}`
        : `found=${outcome.processingStatus}`;
  return `[processing] ${outcome.status} asset=${outcome.assetId} event=${event.id} ${suffix}`;
}
