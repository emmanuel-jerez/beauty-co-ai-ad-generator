import type { StorageContentType } from "~/schemas/storage";

/**
 * The shape of the upload policy, and the fixed timings around it.
 *
 * Deliberately shared rather than `.server`: the browser surface that picks a
 * file has to name the same limits the server enforces, so both sides describe
 * one policy instead of two that drift. Nothing here reads the environment —
 * `storage-policy.server.ts` is what turns deployment configuration into a
 * `StoragePolicy`, and it is the only module that may.
 *
 * That split is load-bearing rather than tidy. This module cannot import the
 * server configuration reader, and a reader that reached `process.env` for
 * itself would be depending on some other import having hydrated `.env` first
 * — a dependency that fails by quietly reporting every deployment value as
 * absent and using the defaults below. `no-shared-env-reads.test.ts` pins the
 * absence of that access, here and in every module beside it.
 */

/** Conservative defaults until the owner settles product brief §27.2–§27.3. */
export const DEFAULT_STORAGE_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
export const DEFAULT_STORAGE_QUARANTINE_TTL_HOURS = 24;

/** A browser has this long to begin and finish the direct upload. */
export const STORAGE_UPLOAD_AUTHORIZATION_TTL_MS = 15 * 60 * 1_000;

/**
 * How long a signed preview URL stays valid.
 *
 * Short because it does not need to be long: the URLs are minted by the loader
 * that renders a page, the browser fetches each image immediately, and a
 * revalidation mints fresh ones. Invariant 7 asks for short-lived and
 * authorized, and five minutes is comfortably inside "short" while surviving a
 * slow connection loading a page of thumbnails.
 */
export const STORAGE_PREVIEW_GRANT_TTL_MS = 5 * 60 * 1_000;

/**
 * Keep an expired grant out of cleanup while Vercel finishes the upload and
 * delivers its separately signed callback. The sweep also reconciles an
 * object that is still present after this window; the grace primarily keeps
 * an in-flight upload away from the claim/delete boundary.
 */
export const STORAGE_UPLOAD_CALLBACK_GRACE_MS = 15 * 60 * 1_000;

/** A dead cron claim becomes eligible for another invocation. */
export const STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS = 10 * 60 * 1_000;

export const STORAGE_EXPIRATION_BATCH_SIZE = 25;

/**
 * How long one Blob operation may run before the expiry sweep stops waiting.
 *
 * The bound the sweep actually needs, and it has to be read against the route
 * rather than against the store. `api.cron.storage-expiry.ts` declares a
 * 60-second budget and this file hands the sweep 25 claims to spend it on,
 * while the Blob SDK retries an unavailable store up to ten times with doubling
 * backoff — a ladder that runs for over a quarter of an hour on its own. So
 * without a bound here a single unreachable object does not merely fail: it
 * consumes the whole invocation, and the two dozen claims it was holding sit in
 * `expiring` until {@link STORAGE_EXPIRATION_CLAIM_TIMEOUT_MS} releases them.
 *
 * Ten seconds is far above the tens of milliseconds a head or a delete takes
 * and still leaves the SDK three internal attempts, so this is a hang guard
 * rather than an impatience. One claim performs at most two operations and the
 * sweep allows each a single immediate retry, which caps a pathological object
 * at a third of the invocation instead of all of it — and the claim is released
 * with a recorded failure, which is the outcome an invocation killed by the
 * platform cannot produce.
 */
export const STORAGE_EXPIRATION_PROVIDER_TIMEOUT_MS = 10_000;

export interface StoragePolicy {
  readonly allowedContentTypes: readonly StorageContentType[];
  readonly maximumUploadSizeInBytes: number;
  readonly quarantineTtlMs: number;
}
