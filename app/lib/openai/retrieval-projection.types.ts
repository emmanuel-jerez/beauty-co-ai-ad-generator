import type { Sha256Checksum } from "~/schemas/asset";
import type { ImageRepresentationId } from "~/schemas/image-representation";
import type {
  ProviderIngestionStatus,
  RetrievalEnvironment,
  RetrievalProjectionClaimId,
  RetrievalProjectionDesiredState,
  RetrievalProjectionId,
  RetrievalProjectionOperationId,
  RetrievalProjectionOperationKind,
  RetrievalProjectionStatus,
  VectorStoreId,
} from "~/schemas/retrieval-projection";

export interface RetrievalProjectionCoordinates {
  readonly environment: RetrievalEnvironment;
  readonly vectorStoreId: VectorStoreId;
}

export interface RetrievalProjectionWork extends RetrievalProjectionCoordinates {
  readonly projectionId: RetrievalProjectionId;
  readonly representationId: ImageRepresentationId;
  readonly assetId: string;
  readonly sourceChecksumSha256: Sha256Checksum;
  readonly representationVersion: string;
  readonly searchableMarkdown: string;
  readonly desiredState: RetrievalProjectionDesiredState;
  readonly status: RetrievalProjectionStatus;
  readonly providerFileId: string | null;
  readonly providerVectorStoreFileId: string | null;
  readonly providerIngestionStatus: ProviderIngestionStatus | null;
  readonly attemptCount: number;
  readonly claimId: RetrievalProjectionClaimId;
}

export type ClaimRetrievalProjectionResult =
  | { readonly status: "claimed"; readonly work: RetrievalProjectionWork }
  | { readonly status: "busy" | "settled" | "failed" | "not-found" };

export interface RetrievalProjectionOperation {
  readonly id: RetrievalProjectionOperationId;
  readonly kind: RetrievalProjectionOperationKind;
  readonly providerFileId: string | null;
  readonly providerVectorStoreFileId: string | null;
}

export interface RetrievalProjectionInventoryItem extends RetrievalProjectionCoordinates {
  readonly projectionId: RetrievalProjectionId;
  readonly representationId: ImageRepresentationId;
  readonly assetId: string;
  readonly sourceChecksumSha256: Sha256Checksum;
  readonly representationVersion: string;
  readonly desiredState: RetrievalProjectionDesiredState;
  readonly status: RetrievalProjectionStatus;
  readonly providerFileId: string | null;
  readonly providerVectorStoreFileId: string | null;
  /** Opaque, short-lived row version for applying this exact observation. */
  readonly stateVersion: string;
}

export type BeginProviderRepairInput = {
  readonly projectionId: RetrievalProjectionId;
  readonly expectedProviderFileId: string;
  readonly expectedStateVersion: string;
} & (
  | {
      readonly fileMissing: true;
      readonly expectedProviderVectorStoreFileId: string | null;
    }
  | {
      readonly fileMissing: false;
      readonly expectedProviderVectorStoreFileId: string;
    }
);

export interface RetrievalProjectionDao {
  reconcileDesired(
    input: RetrievalProjectionCoordinates & {
      readonly limit: number;
    },
  ): Promise<{ readonly created: number; readonly markedAbsent: number }>;
  requestAssetAbsent(input: {
    readonly assetId: string;
    readonly environment: RetrievalEnvironment;
  }): Promise<RetrievalProjectionId[]>;
  listSyncCandidates(input: {
    readonly environment: RetrievalEnvironment;
    readonly limit: number;
    readonly claimedBefore: Date;
    readonly retryFailedBefore: Date;
  }): Promise<RetrievalProjectionId[]>;
  claim(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly attemptedAt: Date;
    readonly claimedBefore: Date;
    readonly retryFailedBefore: Date;
    readonly maxAttempts: number;
  }): Promise<ClaimRetrievalProjectionResult>;
  prepareOperation(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly kind: RetrievalProjectionOperationKind;
    readonly providerFileId?: string;
    readonly providerVectorStoreFileId?: string;
  }): Promise<RetrievalProjectionOperation>;
  recordFileCreated(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly operationId: RetrievalProjectionOperationId;
    readonly providerFileId: string;
  }): Promise<boolean>;
  recordAttached(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly operationId: RetrievalProjectionOperationId;
    readonly providerFileId: string;
    readonly providerVectorStoreFileId: string;
    readonly ingestionStatus: ProviderIngestionStatus;
  }): Promise<boolean>;
  recordRepairDetached(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly operationId: RetrievalProjectionOperationId;
    readonly providerFileId: string;
    readonly providerVectorStoreFileId: string;
  }): Promise<boolean>;
  recordReady(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly ingestionStatus: "completed";
  }): Promise<boolean>;
  recordIndexing(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly ingestionStatus: "in_progress";
  }): Promise<boolean>;
  recordAbsent(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly detachOperationId?: RetrievalProjectionOperationId;
    readonly deleteOperationId?: RetrievalProjectionOperationId;
  }): Promise<boolean>;
  resetProviderState(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly detachOperationId?: RetrievalProjectionOperationId;
    readonly deleteOperationId?: RetrievalProjectionOperationId;
    readonly terminal: boolean;
    readonly errorCode: string;
  }): Promise<boolean>;
  recordFailure(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly claimId: RetrievalProjectionClaimId;
    readonly errorCode: string;
    readonly terminal: boolean;
    readonly operationId?: RetrievalProjectionOperationId;
  }): Promise<void>;
  listInventory(input: {
    readonly environment: RetrievalEnvironment;
  }): Promise<RetrievalProjectionInventoryItem[]>;
  beginProviderRepair(input: BeginProviderRepairInput): Promise<boolean>;
}
