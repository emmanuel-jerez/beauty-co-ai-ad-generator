import { randomUUID } from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Either from "effect/Either";
import * as Schedule from "effect/Schedule";

import type { Database } from "~/lib/db/client.server";
import { runEffectBoundary } from "~/lib/effect/execution-boundary.server";
import {
  uploadExpirationClaimIdSchema,
  type UploadExpirationClaimId,
} from "~/schemas/storage";

import { getStoragePolicy } from "./storage-policy.server";
import {
  DEFAULT_STORAGE_QUARANTINE_TTL_HOURS,
  STORAGE_EXPIRATION_BATCH_SIZE,
  STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS,
  STORAGE_UPLOAD_CALLBACK_GRACE_MS,
} from "./storage-policy";
import type {
  BlobGateway,
  BlobUploadIntentDao,
  ExpirationClaim,
  UploadExpirationSummary,
} from "./storage.types";
import {
  type UploadExpiryClaimError,
  type UploadExpiryPersistenceError,
  type UploadExpiryProviderError,
} from "./upload-expiry-errors.server";
import {
  UploadExpiryBlobService,
  UploadExpiryDaoService,
  uploadExpiryServicesLayer,
  type UploadExpiryBlobService as UploadExpiryBlobServiceType,
  type UploadExpiryDaoService as UploadExpiryDaoServiceType,
} from "./upload-expiry-services.server";
import { createBlobUploadIntentDao } from "./upload-intent.server";

/** Independent expiry records stay serial against one database and Blob store. */
export const UPLOAD_EXPIRY_CONCURRENCY = 1;

/** One immediate provider retry inside this cron invocation. */
export const DEFAULT_IN_PROCESS_PROVIDER_RETRIES = 1;

export interface SweepExpiredUploadsOptions {
  readonly now?: Date;
  readonly limit?: number;
  readonly claimId?: UploadExpirationClaimId;
  readonly quarantineTtlMs?: number;
  readonly inProcessProviderRetries?: number;
}

type UploadExpiryProgramError =
  UploadExpiryClaimError | UploadExpiryPersistenceError;
type UploadExpiryRequirements =
  UploadExpiryDaoServiceType | UploadExpiryBlobServiceType;

interface UploadExpiryRecordOutcome {
  readonly deleted: number;
  readonly confirmedUploads: number;
  readonly reconciledUploads: number;
  readonly failed: number;
}

const FAILED_OUTCOME: UploadExpiryRecordOutcome = {
  deleted: 0,
  confirmedUploads: 0,
  reconciledUploads: 0,
  failed: 1,
};

/** Typed program shared by live and deterministic test Layers. */
export const sweepExpiredUploadsEffect: (
  options?: SweepExpiredUploadsOptions,
) => Effect.Effect<
  UploadExpirationSummary,
  UploadExpiryProgramError,
  UploadExpiryRequirements
> = Effect.fn("storage.sweepExpiredUploads")(function (
  options: SweepExpiredUploadsOptions = {},
) {
  return Effect.gen(function* () {
    // Read the clock inside the generator, not while building the Effect. The
    // grace window, the stale-claim cutoff, and the quarantine deadline are all
    // derived from this one moment, so it has to be the moment the sweep ran.
    // The explicit override stays, and it is how a test pins a fixed moment.
    const now: Date = options.now ?? new Date(yield* Clock.currentTimeMillis);
    const dao = yield* UploadExpiryDaoService;
    const blob = yield* UploadExpiryBlobService;
    const claims = yield* dao.claimExpired({
      claimId:
        options.claimId ?? uploadExpirationClaimIdSchema.parse(randomUUID()),
      now,
      unconfirmedBefore: new Date(
        now.getTime() - STORAGE_UPLOAD_CALLBACK_GRACE_MS,
      ),
      staleBefore: new Date(
        now.getTime() - STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS,
      ),
      limit: options.limit ?? STORAGE_EXPIRATION_BATCH_SIZE,
    });

    const outcomes = yield* Effect.forEach(
      claims,
      (claim) =>
        processExpirationClaim(dao, blob, claim, now, options).pipe(
          Effect.either,
        ),
      { concurrency: UPLOAD_EXPIRY_CONCURRENCY },
    );

    let deleted = 0;
    let confirmedUploads = 0;
    let reconciledUploads = 0;
    let failed = 0;
    let persistenceFailure: UploadExpiryPersistenceError | undefined;

    for (const outcome of outcomes) {
      if (Either.isLeft(outcome)) {
        persistenceFailure ??= outcome.left;
        continue;
      }
      deleted += outcome.right.deleted;
      confirmedUploads += outcome.right.confirmedUploads;
      reconciledUploads += outcome.right.reconciledUploads;
      failed += outcome.right.failed;
    }

    if (persistenceFailure !== undefined) {
      return yield* Effect.fail(persistenceFailure);
    }
    return {
      claimed: claims.length,
      deleted,
      confirmedUploads,
      reconciledUploads,
      failed,
    };
  });
});

export async function sweepExpiredUploads(
  dao: BlobUploadIntentDao,
  blob: BlobGateway,
  options: SweepExpiredUploadsOptions = {},
): Promise<UploadExpirationSummary> {
  return runEffectBoundary(sweepExpiredUploadsEffect(options), {
    operation: "the expired upload sweep",
    layer: uploadExpiryServicesLayer(dao, blob),
  });
}

export async function runExpiredUploadSweep(
  db: Database,
  blob: BlobGateway,
  options: SweepExpiredUploadsOptions = {},
): Promise<UploadExpirationSummary> {
  return sweepExpiredUploads(createBlobUploadIntentDao(db), blob, {
    quarantineTtlMs: getStoragePolicy().quarantineTtlMs,
    ...options,
  });
}

const processExpirationClaim: (
  dao: UploadExpiryDaoServiceType,
  blob: UploadExpiryBlobServiceType,
  claim: ExpirationClaim,
  now: Date,
  options: SweepExpiredUploadsOptions,
) => Effect.Effect<UploadExpiryRecordOutcome, UploadExpiryPersistenceError> =
  Effect.fn("storage.processExpirationClaim")(function (
    dao: UploadExpiryDaoServiceType,
    blob: UploadExpiryBlobServiceType,
    claim: ExpirationClaim,
    now: Date,
    options: SweepExpiredUploadsOptions,
  ) {
    return attemptExpirationClaim(dao, blob, claim, now, options).pipe(
      Effect.catchAll((error) => {
        // A delete failure is itself uncertain: the provider may have applied
        // the request before its response was lost. `complete-expiration` is
        // called only after deletion returned. From either point the claim is
        // the durable uncertainty marker: giving it back would let Library
        // approval mistake absent bytes for an available original. A later
        // sweep reclaims the stale marker, repeats the idempotent delete, and
        // retries completion. Failures before delete remain safe to release.
        const recoverClaim = deletionMayHaveOccurred(error)
          ? Effect.void
          : dao.releaseExpiration({ claim });

        return recoverClaim.pipe(
          Effect.tap(() =>
            Effect.logError(
              `[storage/expiry] failed for upload intent ${claim.id}: ${describeExpectedFailure(error)}`,
            ),
          ),
          Effect.flatMap(() =>
            error._tag === "UploadExpiryPersistenceError"
              ? Effect.fail(error)
              : Effect.succeed(FAILED_OUTCOME),
          ),
        );
      }),
    );
  });

function deletionMayHaveOccurred(
  error: UploadExpiryPersistenceError | UploadExpiryProviderError,
): boolean {
  return (
    (error._tag === "UploadExpiryProviderError" &&
      error.operation === "delete-object") ||
    (error._tag === "UploadExpiryPersistenceError" &&
      error.operation === "complete-expiration")
  );
}

const attemptExpirationClaim: (
  dao: UploadExpiryDaoServiceType,
  blob: UploadExpiryBlobServiceType,
  claim: ExpirationClaim,
  now: Date,
  options: SweepExpiredUploadsOptions,
) => Effect.Effect<
  UploadExpiryRecordOutcome,
  UploadExpiryPersistenceError | UploadExpiryProviderError
> = Effect.fn("storage.attemptExpirationClaim")(function (
  dao: UploadExpiryDaoServiceType,
  blob: UploadExpiryBlobServiceType,
  claim: ExpirationClaim,
  now: Date,
  options: SweepExpiredUploadsOptions,
) {
  return Effect.gen(function* () {
    let deletionEtag: string | null = claim.etag;
    if (claim.uploadedAt === null) {
      const stored = yield* withProviderRetry(
        blob.headIfExists(claim),
        options.inProcessProviderRetries,
      );
      if (stored !== null) {
        const reconciliation = yield* dao.reconcileClaimedUpload({
          claim,
          blob: stored,
          now,
          quarantineExpiresAt: new Date(
            now.getTime() +
              (options.quarantineTtlMs ??
                DEFAULT_STORAGE_QUARANTINE_TTL_HOURS * 60 * 60 * 1_000),
          ),
        });
        if (reconciliation === "recorded") {
          return {
            deleted: 0,
            confirmedUploads: 0,
            reconciledUploads: 1,
            failed: 0,
          };
        }
        if (reconciliation === "lost-claim") return FAILED_OUTCOME;

        // Delete only the ETag just inspected, so a replacement cannot vanish
        // under this worker after a grant mismatch.
        deletionEtag = stored.etag;
      }
    }

    yield* withProviderRetry(
      blob.delete(claim, deletionEtag),
      options.inProcessProviderRetries,
    );
    const recorded = yield* dao.completeExpiration({ claim, now });
    if (!recorded) return FAILED_OUTCOME;

    return {
      deleted: 1,
      confirmedUploads: claim.uploadedAt === null ? 0 : 1,
      reconciledUploads: 0,
      failed: 0,
    };
  });
});

const withProviderRetry: <A>(
  effect: Effect.Effect<A, UploadExpiryProviderError>,
  configuredRetries: number | undefined,
) => Effect.Effect<A, UploadExpiryProviderError> = Effect.fn(
  "storage.withProviderRetry",
)(function <A>(
  effect: Effect.Effect<A, UploadExpiryProviderError>,
  configuredRetries: number | undefined,
) {
  const retries: number = Math.max(
    0,
    Math.floor(configuredRetries ?? DEFAULT_IN_PROCESS_PROVIDER_RETRIES),
  );
  return effect.pipe(
    Effect.retry(
      Schedule.recurs(retries).pipe(
        Schedule.whileInput(
          (error: UploadExpiryProviderError) =>
            error.classification === "transient",
        ),
      ),
    ),
  );
});

function describeExpectedFailure(
  error: UploadExpiryPersistenceError | UploadExpiryProviderError,
): string {
  const normalized: string =
    error.message.trim() === ""
      ? "The upload expiry operation failed."
      : error.message;
  return normalized.length <= 500 ? normalized : `${normalized.slice(0, 500)}…`;
}
