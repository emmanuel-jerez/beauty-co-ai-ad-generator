import type { HeadBlobResult } from "@vercel/blob";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { classifyDatabaseFailure } from "~/lib/db/database-errors.server";
import type {
  BlobUploadIntentId,
  UploadExpirationClaimId,
} from "~/schemas/storage";

import { STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS } from "./storage-policy";

import {
  UploadExpiryClaimError,
  UploadExpiryPersistenceError,
  UploadExpiryProviderError,
} from "./upload-expiry-errors.server";
import { BlobGatewayError } from "./blob-errors.server";
import type {
  BlobGateway,
  BlobUploadIntentDao,
  ExpirationClaim,
} from "./storage.types";

export interface UploadExpiryDaoService {
  readonly claimExpired: (input: {
    readonly claimId: UploadExpirationClaimId;
    readonly now: Date;
    readonly unconfirmedBefore: Date;
    readonly staleBefore: Date;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<ExpirationClaim>, UploadExpiryClaimError>;
  readonly reconcileClaimedUpload: (input: {
    readonly claim: ExpirationClaim;
    readonly blob: HeadBlobResult;
    readonly now: Date;
    readonly quarantineExpiresAt: Date;
  }) => Effect.Effect<
    "recorded" | "lost-claim" | "mismatch",
    UploadExpiryPersistenceError
  >;
  readonly completeExpiration: (input: {
    readonly claim: ExpirationClaim;
    readonly now: Date;
  }) => Effect.Effect<boolean, UploadExpiryPersistenceError>;
  readonly releaseExpiration: (input: {
    readonly claim: ExpirationClaim;
  }) => Effect.Effect<void, UploadExpiryPersistenceError>;
}

export interface UploadExpiryBlobService {
  readonly headIfExists: (
    claim: ExpirationClaim,
  ) => Effect.Effect<HeadBlobResult | null, UploadExpiryProviderError>;
  readonly delete: (
    claim: ExpirationClaim,
    etag: string | null,
  ) => Effect.Effect<void, UploadExpiryProviderError>;
}

export const UploadExpiryDaoService =
  Context.GenericTag<UploadExpiryDaoService>("@beautyco/storage-expiry/dao");

export const UploadExpiryBlobService =
  Context.GenericTag<UploadExpiryBlobService>("@beautyco/storage-expiry/blob");

export function uploadExpiryDaoLayer(
  dao: BlobUploadIntentDao,
): Layer.Layer<UploadExpiryDaoService> {
  const claimExpired: UploadExpiryDaoService["claimExpired"] = Effect.fn(
    "storage.expiryDao.claimExpired",
  )((input) =>
    adapterEffect(
      () => dao.claimExpired(input),
      (error) => {
        if (error instanceof UploadExpiryClaimError) return error;
        const classification = classifyDatabaseFailure(error);
        return classification === undefined
          ? undefined
          : new UploadExpiryClaimError({
              classification,
              operation: "claim-expired",
              message: "Expired upload intents could not be claimed.",
            });
      },
    ),
  );
  const reconcileClaimedUpload: UploadExpiryDaoService["reconcileClaimedUpload"] =
    Effect.fn("storage.expiryDao.reconcileClaimedUpload")((input) =>
      persistenceEffect(
        () => dao.reconcileClaimedUpload(input),
        "reconcile-upload",
        input.claim.id,
      ),
    );
  const completeExpiration: UploadExpiryDaoService["completeExpiration"] =
    Effect.fn("storage.expiryDao.completeExpiration")((input) =>
      persistenceEffect(
        () => dao.completeExpiration(input),
        "complete-expiration",
        input.claim.id,
      ),
    );
  const releaseExpiration: UploadExpiryDaoService["releaseExpiration"] =
    Effect.fn("storage.expiryDao.releaseExpiration")((input) =>
      persistenceEffect(
        () => dao.releaseExpiration(input),
        "release-expiration",
        input.claim.id,
      ),
    );

  return Layer.succeed(UploadExpiryDaoService, {
    claimExpired,
    reconcileClaimedUpload,
    completeExpiration,
    releaseExpiration,
  });
}

/**
 * The Blob store as an Effect service, cancellable and bounded.
 *
 * `attemptTimeoutMs` belongs to this layer rather than to the sweep program
 * because it bounds one call, not one claim: the sweep's retry re-runs the whole
 * effect below, timeout included, so the bound is per attempt wherever it is
 * asked for again. It is a parameter rather than a constant only so a test can
 * make it small; the sweep leaves it alone.
 */
export function uploadExpiryBlobLayer(
  blob: BlobGateway,
  attemptTimeoutMs: number = STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS,
): Layer.Layer<UploadExpiryBlobService> {
  const headIfExists: UploadExpiryBlobService["headIfExists"] = Effect.fn(
    "storage.expiryBlob.headIfExists",
  )((claim) =>
    providerEffect(
      (signal) => blob.headIfExists(claim.pathname, signal),
      "inspect-object",
      claim.id,
      attemptTimeoutMs,
    ),
  );
  const deleteObject: UploadExpiryBlobService["delete"] = Effect.fn(
    "storage.expiryBlob.delete",
  )((claim, etag) =>
    providerEffect(
      (signal) => blob.delete(claim.pathname, etag, signal),
      "delete-object",
      claim.id,
      attemptTimeoutMs,
    ),
  );

  return Layer.succeed(UploadExpiryBlobService, {
    headIfExists,
    delete: deleteObject,
  });
}

export function uploadExpiryServicesLayer(
  dao: BlobUploadIntentDao,
  blob: BlobGateway,
  attemptTimeoutMs?: number,
): Layer.Layer<UploadExpiryDaoService | UploadExpiryBlobService> {
  return Layer.merge(
    uploadExpiryDaoLayer(dao),
    attemptTimeoutMs === undefined
      ? uploadExpiryBlobLayer(blob)
      : uploadExpiryBlobLayer(blob, attemptTimeoutMs),
  );
}

const persistenceEffect: <A>(
  operation: () => Promise<A>,
  name: UploadExpiryPersistenceError["operation"],
  intentId: BlobUploadIntentId,
) => Effect.Effect<A, UploadExpiryPersistenceError> = Effect.fn(
  "storage.expiryDao.persistenceEffect",
)(function <A>(
  operation: () => Promise<A>,
  name: UploadExpiryPersistenceError["operation"],
  intentId: BlobUploadIntentId,
) {
  // No signal reaches the query below, and that is two decisions agreeing
  // rather than an omission. The pinned driver has nowhere to put one — neither
  // `@neondatabase/serverless` nor Drizzle's neon-serverless session accepts an
  // `AbortSignal` on a query — and every write here is half of the claim
  // protocol: releasing a claim, or recording that an object is gone. A write
  // cancelled between the store and the row is exactly the inconsistency the
  // claim protocol exists to avoid, so it stays uncancellable, and the stale
  // claim timeout is what recovers an invocation that died holding one.
  return adapterEffect(operation, (error) => {
    if (error instanceof UploadExpiryPersistenceError) return error;
    const classification = classifyDatabaseFailure(error);
    return classification === undefined
      ? undefined
      : new UploadExpiryPersistenceError({
          classification,
          operation: name,
          intentId,
          message: "An upload expiration outcome could not be persisted.",
        });
  });
});

/**
 * One Blob call, cancelled rather than waited out when it overruns.
 *
 * The timeout and the signal are one mechanism, not two: expiring the deadline
 * interrupts the fiber, `Effect.tryPromise` aborts the signal it handed the
 * gateway, and the SDK abandons the request instead of finishing it against a
 * fiber nobody is waiting for. Classified transient because a call that hung is
 * a bad moment rather than a verdict on the object — the sweep's own retry may
 * take it, and the outbox-shaped alternative, failing the intent permanently,
 * would be wrong.
 */
const providerEffect: <A>(
  operation: (signal: AbortSignal) => Promise<A>,
  name: UploadExpiryProviderError["operation"],
  intentId: BlobUploadIntentId,
  attemptTimeoutMs: number,
) => Effect.Effect<A, UploadExpiryProviderError> = Effect.fn(
  "storage.expiryBlob.providerEffect",
)(function <A>(
  operation: (signal: AbortSignal) => Promise<A>,
  name: UploadExpiryProviderError["operation"],
  intentId: BlobUploadIntentId,
  attemptTimeoutMs: number,
) {
  return adapterEffect(operation, (error) =>
    error instanceof UploadExpiryProviderError
      ? error
      : error instanceof BlobGatewayError
        ? new UploadExpiryProviderError({
            classification: error.classification,
            operation: name,
            intentId,
            message:
              "Private Blob storage could not complete an expiry operation.",
          })
        : undefined,
  ).pipe(
    Effect.timeoutFail({
      duration: attemptTimeoutMs,
      onTimeout: () =>
        new UploadExpiryProviderError({
          classification: "transient",
          operation: name,
          intentId,
          message:
            "Private Blob storage did not answer inside the time this sweep allows one operation.",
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
 * `operation` receives the signal `Effect.tryPromise` supplies so a seam that
 * can be cancelled is able to take it. A seam that cannot simply ignores the
 * parameter, which is what the database adapters above do for the reason
 * recorded there.
 */
const adapterEffect: <A, E>(
  operation: (signal: AbortSignal) => PromiseLike<A>,
  classify: (error: unknown) => E | undefined,
) => Effect.Effect<A, E> = Effect.fn("storage.expiry.adapterEffect")(function <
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
