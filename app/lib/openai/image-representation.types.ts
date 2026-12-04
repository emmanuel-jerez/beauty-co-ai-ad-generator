import type {
  AssetDerivativeContentType,
  Sha256Checksum,
} from "~/schemas/asset";
import type {
  ImageRepresentationJobId,
  ImageRepresentationUsage,
  ImageVisualProfile,
} from "~/schemas/image-representation";
import type { OutboxEventType } from "~/schemas/outbox";
import type { OutboxIdempotencyKey } from "~/schemas/outbox";
import type { DerivativePathname } from "~/schemas/storage";

import type { ImageRepresentationExecutionContract } from "./image-representation-policy";

export interface ImageRepresentationEventOptions {
  /** Reserved database-test seam; product callers always omit it. */
  readonly eventTypeOverride?: OutboxEventType;
}

export interface ImageRepresentationWork {
  readonly jobId: ImageRepresentationJobId;
  readonly assetId: string;
  readonly sourceChecksumSha256: Sha256Checksum;
  readonly representationVersion: string;
  readonly retryGeneration: number;
  readonly pathname: DerivativePathname;
  readonly contentType: AssetDerivativeContentType;
}

export type ClaimImageRepresentationResult =
  | { readonly status: "claimed"; readonly work: ImageRepresentationWork }
  | { readonly status: "already-ready" }
  | { readonly status: "unsupported-version" }
  | { readonly status: "stale-event" }
  | { readonly status: "not-eligible" }
  | { readonly status: "not-found" };

export interface GeneratedImageRepresentation {
  readonly responseId: string;
  readonly model: string;
  readonly profile: ImageVisualProfile;
  readonly usage: ImageRepresentationUsage;
}

export interface ImageProfileProvider {
  analyze(input: {
    readonly jobId: ImageRepresentationJobId;
    readonly contract: ImageRepresentationExecutionContract;
    /** Stable for automatic replay; changes only for an explicit retry generation. */
    readonly operationId: OutboxIdempotencyKey;
    readonly imageBytes: Uint8Array;
    readonly contentType: AssetDerivativeContentType;
    readonly signal: AbortSignal;
  }): Promise<GeneratedImageRepresentation>;
}

export interface RecordImageRepresentationInput extends GeneratedImageRepresentation {
  readonly work: ImageRepresentationWork;
  readonly contract: ImageRepresentationExecutionContract;
  readonly searchableMarkdown: string;
}

export type RetryImageRepresentationResult =
  | { readonly status: "queued" }
  | { readonly status: "not-failed" }
  | { readonly status: "not-eligible" };

export interface ImageRepresentationDao {
  claim(input: {
    readonly jobId: ImageRepresentationJobId;
    readonly assetId: string;
    readonly sourceChecksumSha256: Sha256Checksum;
    readonly representationVersion: string;
    readonly contract: ImageRepresentationExecutionContract;
    readonly retryGeneration: number;
    readonly attemptedAt: Date;
  }): Promise<ClaimImageRepresentationResult>;
  recordReady(input: RecordImageRepresentationInput): Promise<boolean>;
  recordAttemptFailure(input: {
    readonly work: ImageRepresentationWork;
    readonly terminal: boolean;
    readonly errorCode: string;
  }): Promise<void>;
  /** Reflect terminal delivery exhaustion into the user-visible job lifecycle. */
  reconcileFailedDeliveries(): Promise<number>;
  reconcileCurrent(input: { readonly limit: number }): Promise<number>;
  retryFailed(input: {
    readonly assetId: string;
    readonly actorUserId: string;
    readonly requestedAt: Date;
  }): Promise<RetryImageRepresentationResult>;
}
