import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { classifyDatabaseFailure } from "~/lib/db/database-errors.server";
import { BlobGatewayError } from "~/lib/storage/blob-errors.server";
import type { BlobGateway } from "~/lib/storage/storage.types";
import type { AssetDerivativeContentType } from "~/schemas/asset";
import type { DerivativePathname, QuarantinePathname } from "~/schemas/storage";

import {
  AssetProcessingClaimError,
  AssetProcessingPersistenceError,
  AssetProcessingProviderError,
} from "./processing-errors.server";
import { PROVIDER_ATTEMPT_TIMEOUT_MS } from "./processing-policy";
import type {
  AssetProcessingDao,
  ClaimAssetForProcessingResult,
  RecordProcessedAssetInput,
  RecordProcessingOutcomeResult,
  RecordRejectedAssetInput,
} from "./processing.types";

/**
 * The database and storage gateways processing depends on, as Effect services.
 *
 * Same arrangement the outbox and the expiry sweep use, for the same reason: the
 * program below states what it needs, a live Layer binds it to the real thing,
 * and a test Layer binds it to something that can be made to fail on command.
 * Nothing reaches a database or a network without having been asked for.
 */

export interface AssetProcessingDaoService {
  readonly claimForProcessing: (input: {
    readonly assetId: string;
  }) => Effect.Effect<ClaimAssetForProcessingResult, AssetProcessingClaimError>;
  readonly recordProcessed: (
    input: RecordProcessedAssetInput,
  ) => Effect.Effect<
    RecordProcessingOutcomeResult,
    AssetProcessingPersistenceError
  >;
  readonly recordRejected: (
    input: RecordRejectedAssetInput,
  ) => Effect.Effect<
    RecordProcessingOutcomeResult,
    AssetProcessingPersistenceError
  >;
}

export interface AssetProcessingBlobService {
  readonly readOriginal: (input: {
    readonly assetId: string;
    readonly pathname: QuarantinePathname;
    readonly maximumBytes: number;
  }) => Effect.Effect<Uint8Array, AssetProcessingProviderError>;
  readonly writeDerivative: (input: {
    readonly assetId: string;
    readonly pathname: DerivativePathname;
    readonly contentType: AssetDerivativeContentType;
    readonly bytes: Uint8Array;
  }) => Effect.Effect<void, AssetProcessingProviderError>;
}

export const AssetProcessingDaoService =
  Context.GenericTag<AssetProcessingDaoService>("@beautyco/processing/dao");

export const AssetProcessingBlobService =
  Context.GenericTag<AssetProcessingBlobService>("@beautyco/processing/blob");

export function assetProcessingDaoLayer(
  dao: AssetProcessingDao,
): Layer.Layer<AssetProcessingDaoService> {
  const claimForProcessing: AssetProcessingDaoService["claimForProcessing"] =
    Effect.fn("processing.dao.claimForProcessing")((input) =>
      adapterEffect(
        () => dao.claimForProcessing(input),
        (error) => {
          if (error instanceof AssetProcessingClaimError) return error;
          const classification = classifyDatabaseFailure(error);
          return classification === undefined
            ? undefined
            : new AssetProcessingClaimError({
                classification,
                operation: "claim",
                assetId: input.assetId,
                message: "The asset could not be claimed for processing.",
              });
        },
      ),
    );
  const recordProcessed: AssetProcessingDaoService["recordProcessed"] =
    Effect.fn("processing.dao.recordProcessed")((input) =>
      persistenceEffect(
        () => dao.recordProcessed(input),
        "record-ready",
        input.assetId,
      ),
    );
  const recordRejected: AssetProcessingDaoService["recordRejected"] = Effect.fn(
    "processing.dao.recordRejected",
  )((input) =>
    persistenceEffect(
      () => dao.recordRejected(input),
      "record-rejected",
      input.assetId,
    ),
  );

  return Layer.succeed(AssetProcessingDaoService, {
    claimForProcessing,
    recordProcessed,
    recordRejected,
  });
}

/**
 * The Blob store as an Effect service, cancellable and bounded.
 *
 * `attemptTimeoutMs` bounds one call rather than one asset, which is what makes
 * it per attempt: `withProviderRetry` in `process-asset.server.ts` re-runs the
 * whole effect below, deadline included. It is a parameter only so a test can
 * make it small; the consumer leaves it alone.
 */
export function assetProcessingBlobLayer(
  blob: BlobGateway,
  attemptTimeoutMs: number = PROVIDER_ATTEMPT_TIMEOUT_MS,
): Layer.Layer<AssetProcessingBlobService> {
  const readOriginal: AssetProcessingBlobService["readOriginal"] = Effect.fn(
    "processing.blob.readOriginal",
  )((input) =>
    providerEffect(
      (signal) => blob.readBytes(input.pathname, input.maximumBytes, signal),
      "read-original",
      input.assetId,
      "The quarantined original could not be read.",
      attemptTimeoutMs,
    ),
  );
  const writeDerivative: AssetProcessingBlobService["writeDerivative"] =
    Effect.fn("processing.blob.writeDerivative")((input) =>
      providerEffect(
        (signal) =>
          blob.writeBytes(
            {
              pathname: input.pathname,
              contentType: input.contentType,
              bytes: input.bytes,
            },
            signal,
          ),
        "write-derivative",
        input.assetId,
        "A safe preview could not be stored.",
        attemptTimeoutMs,
      ),
    );

  return Layer.succeed(AssetProcessingBlobService, {
    readOriginal,
    writeDerivative,
  });
}

export function assetProcessingServicesLayer(
  dao: AssetProcessingDao,
  blob: BlobGateway,
  attemptTimeoutMs?: number,
): Layer.Layer<AssetProcessingDaoService | AssetProcessingBlobService> {
  return Layer.merge(
    assetProcessingDaoLayer(dao),
    attemptTimeoutMs === undefined
      ? assetProcessingBlobLayer(blob)
      : assetProcessingBlobLayer(blob, attemptTimeoutMs),
  );
}

const persistenceEffect: <A>(
  operation: () => Promise<A>,
  name: AssetProcessingPersistenceError["operation"],
  assetId: string,
) => Effect.Effect<A, AssetProcessingPersistenceError> = Effect.fn(
  "processing.dao.persistenceEffect",
)(function <A>(
  operation: () => Promise<A>,
  name: AssetProcessingPersistenceError["operation"],
  assetId: string,
) {
  // No signal reaches the query below, and the reason is the same one recorded
  // in `upload-expiry-services.server.ts`: the pinned driver accepts none —
  // neither `@neondatabase/serverless` nor Drizzle's neon-serverless session
  // takes an `AbortSignal` on a query — and each write here is the moment an
  // asset stops being in flight. Cancelling one between the derivative objects
  // being stored and the row naming them is the inconsistency the claim
  // protocol exists to avoid, so it stays uncancellable.
  return adapterEffect(operation, (error) => {
    if (error instanceof AssetProcessingPersistenceError) return error;
    const classification = classifyDatabaseFailure(error);
    return classification === undefined
      ? undefined
      : new AssetProcessingPersistenceError({
          classification,
          operation: name,
          assetId,
          message: "A processing outcome could not be recorded.",
        });
  });
});

/**
 * One Blob call, cancelled rather than waited out when it overruns.
 *
 * The deadline and the signal are one mechanism: expiring it interrupts the
 * fiber, `Effect.tryPromise` aborts the signal it handed the gateway, and the
 * SDK abandons the request instead of finishing it against a fiber nobody is
 * waiting for. Transient, because a call that hung says nothing about the file
 * — the in-process retry may take it, and the outbox decides whether the asset
 * is worth another sandbox.
 */
const providerEffect: <A>(
  operation: (signal: AbortSignal) => Promise<A>,
  name: AssetProcessingProviderError["operation"],
  assetId: string,
  message: string,
  attemptTimeoutMs: number,
) => Effect.Effect<A, AssetProcessingProviderError> = Effect.fn(
  "processing.blob.providerEffect",
)(function <A>(
  operation: (signal: AbortSignal) => Promise<A>,
  name: AssetProcessingProviderError["operation"],
  assetId: string,
  message: string,
  attemptTimeoutMs: number,
) {
  return adapterEffect(operation, (error) =>
    error instanceof AssetProcessingProviderError
      ? error
      : error instanceof BlobGatewayError
        ? new AssetProcessingProviderError({
            classification: error.classification,
            operation: name,
            assetId,
            message,
          })
        : undefined,
  ).pipe(
    Effect.timeoutFail({
      duration: attemptTimeoutMs,
      onTimeout: () =>
        new AssetProcessingProviderError({
          classification: "transient",
          operation: name,
          assetId,
          message:
            "Private Blob storage did not answer inside the time one processing attempt allows it.",
        }),
    }),
  );
});

type AdapterFailure<E> =
  | { readonly _tag: "Expected"; readonly error: E }
  | { readonly _tag: "Defect"; readonly defect: unknown };

/**
 * Unknown adapter rejections are defects, never candidates for retry state.
 *
 * `operation` receives the signal `Effect.tryPromise` supplies, so a seam that
 * can be cancelled is able to take it; the database adapters above ignore the
 * parameter for the reason recorded there.
 *
 * A third copy of the same twelve lines that sit in `outbox-services.server.ts`
 * and `upload-expiry-services.server.ts`. Deliberately not extracted here:
 * folding the three together means editing two modules this change has no other
 * business in, and it is worth doing on its own where it can be reviewed as the
 * refactor it is. The retired Phase 2 plan recorded this as DISC-13 after
 * inheriting it from the earlier Effect runtime plan; Git retains that decision
 * history after both completed plans were deleted.
 */
const adapterEffect: <A, E>(
  operation: (signal: AbortSignal) => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) => Effect.Effect<A, E> = Effect.fn("processing.adapterEffect")(function <
  A,
  E,
>(
  operation: (signal: AbortSignal) => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) {
  return Effect.tryPromise({
    try: operation,
    catch: (error): AdapterFailure<E> => {
      const expected = classify(error);
      return expected === undefined
        ? { _tag: "Defect", defect: error }
        : { _tag: "Expected", error: expected };
    },
  }).pipe(
    Effect.catchAll((failure) =>
      failure._tag === "Expected"
        ? Effect.fail(failure.error)
        : Effect.die(failure.defect),
    ),
  );
});
