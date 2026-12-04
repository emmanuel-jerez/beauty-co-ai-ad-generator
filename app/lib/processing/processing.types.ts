import type {
  AssetDerivativeContentType,
  AssetDerivativeKind,
  AssetProcessingStatus,
  Sha256Checksum,
} from "~/schemas/asset";
import type { AssetRejectionReasonKey } from "~/schemas/asset-processing";
import type {
  DerivativePathname,
  QuarantinePathname,
  StorageContentType,
} from "~/schemas/storage";

/** Everything processing needs about the asset it was asked to process. */
export interface AssetProcessingWork {
  readonly assetId: string;
  /** The private quarantine pathname the original was uploaded to. */
  readonly pathname: QuarantinePathname;
  /** The type the uploader declared, which the decoder's answer is checked against. */
  readonly contentType: StorageContentType;
}

/**
 * What asking for an asset produced.
 *
 * Answers rather than an error channel, because most of them are ordinary.
 * `already-terminal` is what a replayed event finds — the outbox guarantees one
 * dispatcher at a time, not that a claim which died after the work but before
 * the acknowledgement is never replayed — and it means the event is done.
 * `not-claimable` is the asset sitting in a state processing has no business
 * touching, and `not-found` is an event naming an asset that is not there;
 * both are facts about the system rather than database failures, and neither is
 * worth spending retries on.
 */
export type ClaimAssetForProcessingResult =
  | { readonly status: "claimed"; readonly work: AssetProcessingWork }
  | { readonly status: "not-found" }
  | {
      readonly status: "already-terminal";
      readonly processingStatus: AssetProcessingStatus;
    }
  | {
      readonly status: "not-claimable";
      readonly processingStatus: AssetProcessingStatus;
      /** What made the asset unusable, for the operator-facing log line. */
      readonly detail: "unexpected-state" | "no-upload-intent";
    };

/** One derivative, after its bytes are in the Blob store and before its row is. */
export interface PersistedDerivative {
  readonly kind: AssetDerivativeKind;
  readonly pathname: DerivativePathname;
  readonly contentType: AssetDerivativeContentType;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly sizeInBytes: number;
  readonly checksumSha256: Sha256Checksum;
}

export interface RecordProcessedAssetInput {
  readonly assetId: string;
  /** The checksum of record, computed inside the sandbox (D-8). */
  readonly checksumSha256: Sha256Checksum;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly sizeInBytes: number;
  readonly derivatives: readonly PersistedDerivative[];
}

/**
 * Whether the outcome was written, and what was there instead when it was not.
 *
 * The losing branch reports the status it found rather than a bare `false`,
 * because "someone else finished this asset" and "which terminal state they
 * finished it in" are both facts the caller has to report and neither is safe to
 * assume. The expiry sweep is the realistic other writer: it can reject an asset
 * whose quarantine window closed while a sandbox was still working on it.
 */
export type RecordProcessingOutcomeResult =
  | { readonly recorded: true }
  | {
      readonly recorded: false;
      readonly processingStatus: AssetProcessingStatus;
    };

export interface RecordRejectedAssetInput {
  readonly assetId: string;
  /** One of the fixed sentences in `app/schemas/asset-processing.ts`. */
  readonly reason: string;
  readonly reasonKey: AssetRejectionReasonKey;
}

/**
 * The database half of processing, and nothing else.
 *
 * The indirection buys the same thing it buys the outbox dispatcher: the
 * interesting logic here is what happens when a decoder reports a bad file, when
 * a claim finds an asset someone else already finished, and when a derivative
 * write succeeds but its row does not — all of which are unit tests against this
 * interface and none of which are reachable against a live client without a
 * database and a sandbox. The guarantees a fake cannot vouch for — that a
 * transition is atomic with its derivative rows and its audit record — get a
 * real Postgres in `asset-processing.db.test.ts`.
 */
export interface AssetProcessingDao {
  /**
   * Move the asset `quarantined → processing`, or report why not.
   *
   * Re-entrant on purpose: an asset already `processing` is claimed again rather
   * than refused, because the state machine has no way back to `quarantined`
   * (`app/schemas/asset.ts`) and a retried event must be able to finish the work
   * a killed invocation started. What keeps two workers out of the same asset is
   * the outbox claim itself — one dispatcher holds the event at a time — not
   * this row.
   */
  claimForProcessing(input: {
    readonly assetId: string;
  }): Promise<ClaimAssetForProcessingResult>;

  /**
   * Record `ready`: the checksum of record, the measured dimensions, one row per
   * derivative, and the audit event, in one transaction.
   */
  recordProcessed(
    input: RecordProcessedAssetInput,
  ): Promise<RecordProcessingOutcomeResult>;

  /** Record `rejected` with its reason (invariant 3). */
  recordRejected(
    input: RecordRejectedAssetInput,
  ): Promise<RecordProcessingOutcomeResult>;
}

/** How one asset's processing ended. None of these are failures. */
export type AssetProcessingOutcome =
  | {
      readonly status: "ready";
      readonly assetId: string;
      readonly derivatives: number;
    }
  | {
      readonly status: "rejected";
      readonly assetId: string;
      readonly reasonKey: AssetRejectionReasonKey;
    }
  | {
      readonly status: "skipped";
      readonly assetId: string;
      readonly processingStatus: AssetProcessingStatus;
    };
