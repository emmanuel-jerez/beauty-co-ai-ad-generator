import type { HeadBlobResult, IssuedSignedToken } from "@vercel/blob";

import type { Asset, BlobUploadIntent } from "~/lib/db/db.types";
import type { AssetDerivativeContentType, AssetPurpose } from "~/schemas/asset";
import type {
  BlobUploadIntentId,
  DerivativePathname,
  QuarantinePathname,
  StorageContentType,
  UploadExpirationClaimId,
} from "~/schemas/storage";
import type {
  GeneratedOutputPathname,
  GenerationOutputFileContentType,
} from "~/schemas/generation";

export interface PrepareUploadIntentInput {
  readonly actorUserId: string;
  readonly purpose: AssetPurpose;
  readonly originalFilename: string;
  readonly contentType: StorageContentType;
  readonly maximumSizeInBytes: number;
  readonly expiresAt: Date;
}

/** What preparing an upload creates: the asset and the intent that feeds it. */
export interface PreparedUploadIntent {
  readonly intent: BlobUploadIntent;
  readonly asset: Asset;
}

export interface FindUploadIntentInput {
  readonly id: BlobUploadIntentId;
  readonly actorUserId: string;
  readonly pathname: QuarantinePathname;
  readonly now: Date;
}

export interface CompleteUploadInput {
  readonly id: BlobUploadIntentId;
  readonly pathname: QuarantinePathname;
  readonly blob: HeadBlobResult;
  readonly now: Date;
  readonly quarantineExpiresAt: Date;
}

export interface ReconcileClaimedUploadInput {
  readonly claim: ExpirationClaim;
  readonly blob: HeadBlobResult;
  readonly now: Date;
  readonly quarantineExpiresAt: Date;
}

export interface ExpirationClaim {
  readonly id: BlobUploadIntentId;
  /** Null only on rows that predate the asset domain (Phase 1 intents). */
  readonly assetId: string | null;
  readonly pathname: QuarantinePathname;
  readonly etag: string | null;
  readonly uploadedAt: Date | null;
  readonly claimId: UploadExpirationClaimId;
}

export interface UploadExpirationSummary {
  readonly claimed: number;
  readonly deleted: number;
  readonly confirmedUploads: number;
  readonly reconciledUploads: number;
  readonly failed: number;
}

export interface BlobUploadIntentDao {
  create(input: PrepareUploadIntentInput): Promise<PreparedUploadIntent>;
  findSignable(input: FindUploadIntentInput): Promise<BlobUploadIntent | null>;
  markAuthorized(input: FindUploadIntentInput): Promise<boolean>;
  completeUpload(input: CompleteUploadInput): Promise<"recorded" | "duplicate">;
  reconcileClaimedUpload(
    input: ReconcileClaimedUploadInput,
  ): Promise<"recorded" | "lost-claim" | "mismatch">;
  claimExpired(input: {
    readonly claimId: UploadExpirationClaimId;
    readonly now: Date;
    readonly unconfirmedBefore: Date;
    readonly staleBefore: Date;
    readonly limit: number;
  }): Promise<ExpirationClaim[]>;
  completeExpiration(input: {
    readonly claim: ExpirationClaim;
    readonly now: Date;
  }): Promise<boolean>;
  releaseExpiration(input: { readonly claim: ExpirationClaim }): Promise<void>;
}

/**
 * The private Blob store, as the operations this repository performs on it.
 *
 * Four of them take an `AbortSignal`, and which four is not arbitrary: they are
 * exactly the operations a scheduled Effect program runs. `Effect.tryPromise`
 * hands one out per call, so an interrupted fiber — a per-attempt timeout, a
 * cron invocation winding down — cancels the request in flight instead of
 * leaving it running against a fiber nobody is waiting for. The SDK retries a
 * 5xx up to ten times with doubling backoff, a ladder that outlasts every cron
 * budget in this repository on its own, so the signal is also the only thing
 * that bounds it.
 *
 * The three that do not are the ones a loader or an action calls while a
 * browser waits on the response. React Router owns that lifecycle and the
 * request either finishes or the connection drops; there is no fiber to
 * interrupt, so there would be nothing to pass.
 */
export interface BlobGateway {
  issueUploadToken(input: {
    readonly pathname: QuarantinePathname;
    readonly contentType: StorageContentType;
    readonly maximumSizeInBytes: number;
    readonly validUntil: number;
  }): Promise<IssuedSignedToken>;
  /**
   * A short-lived, exact-path URL for one safe derivative.
   *
   * The parameter is a `DerivativePathname` rather than a string because of what
   * product brief §14 requires: a presigned URL may only ever point at bytes
   * this application re-encoded. Originals are read server-side with
   * `readBytes`, which mints nothing, so this is the only operation here that
   * hands a URL to a browser — and the type is what stops the next caller from
   * handing it a quarantine pathname. The implementation refuses one outright,
   * because a brand can be parsed onto any string.
   */
  createReadGrant(
    pathname: DerivativePathname | GeneratedOutputPathname,
    validUntil?: number,
  ): Promise<BlobReadGrant>;
  head(pathname: string): Promise<HeadBlobResult>;
  headIfExists(
    pathname: QuarantinePathname | GeneratedOutputPathname,
    signal?: AbortSignal,
  ): Promise<HeadBlobResult | null>;
  delete(
    pathname: QuarantinePathname,
    etag: string | null,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * The object's bytes, server-side.
   *
   * `maximumBytes` is a second opinion rather than the enforcement — the upload
   * grant already capped what could be stored — but scheduled processing loads
   * an object into memory, so it refuses to be surprised by either an uploader
   * original or an application-produced derivative.
   */
  readBytes(
    pathname: QuarantinePathname | DerivativePathname | GeneratedOutputPathname,
    maximumBytes: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
  /** Store one re-encoded derivative at a server-generated pathname. */
  writeBytes(
    input: {
      readonly pathname: DerivativePathname;
      readonly contentType: AssetDerivativeContentType;
      readonly bytes: Uint8Array;
    },
    signal?: AbortSignal,
  ): Promise<void>;
}

/** Generation-only extension; upload/processing fakes need not implement it. */
export interface GeneratedBlobGateway {
  writeGeneratedBytes(
    input: {
      readonly pathname: GeneratedOutputPathname;
      readonly contentType: GenerationOutputFileContentType;
      readonly bytes: Uint8Array;
    },
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface BlobReadGrant {
  readonly url: string;
  readonly validUntil: number;
}
