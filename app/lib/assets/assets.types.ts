import type {
  AssetDerivativeContentType,
  AssetProcessingStatus,
  AssetReferenceStatus,
  AssetGovernanceSubmission,
  AssetReviewDecision,
} from "~/schemas/asset";
import type { DerivativePathname } from "~/schemas/storage";
import type { ImageAiReadiness } from "~/schemas/image-representation";
import type { OutboxEventType } from "~/schemas/outbox";

/**
 * The safe raster the ingestion pipeline produced for a list view.
 *
 * A row here is the only thing that may become an image URL: Postgres pins
 * every derivative to `previews/{assetId}/{kind}.{jpg|png|webp}` and to the
 * three formats §14 lets a browser render, so serving one is safe by
 * construction rather than by review (invariant 8).
 */
export interface AssetThumbnail {
  readonly pathname: DerivativePathname;
  readonly contentType: AssetDerivativeContentType;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

/**
 * One uploaded asset as the ingestion list needs it.
 *
 * Deliberately not the whole row. The checksum of record, the quarantine
 * pathname, and the approval columns are all facts the server works with; a
 * page that watches an upload become `ready` needs none of them.
 */
export interface UploadedAsset {
  readonly id: string;
  readonly originalFilename: string;
  readonly sizeInBytes: number | null;
  readonly processingStatus: AssetProcessingStatus;
  readonly processingRejectionReason: string | null;
  readonly referenceStatus: AssetReferenceStatus;
  readonly createdAt: Date;
  readonly thumbnail: AssetThumbnail | null;
}

/** The person responsible for a candidate or approved reference. */
export interface LibraryAssetOwner {
  readonly displayName: string | null;
  readonly email: string;
}

/** Facts shared by the review queue and the approved Library listing. */
export interface GovernedLibraryAsset {
  readonly id: string;
  readonly originalFilename: string;
  readonly sizeInBytes: number | null;
  readonly createdAt: Date;
  readonly owner: LibraryAssetOwner;
  readonly thumbnail: AssetThumbnail | null;
}

/** A processed reference waiting for an authorized human decision. */
export type LibraryReviewCandidate = GovernedLibraryAsset;

/** A permanent reference that an authorized human admitted to the Library. */
export interface ApprovedLibraryReference extends GovernedLibraryAsset {
  readonly approvedAt: Date;
  /** Readiness of the current checksum/version's derived AI profile. */
  readonly aiReadiness: ImageAiReadiness;
}

export interface ListUploadedAssetsInput {
  /** Neon's UUID for the person whose uploads are being listed. */
  readonly uploaderUserId: string;
  readonly limit: number;
}

export interface AssetLibraryDao {
  /**
   * The uploader's own assets, newest first, each with its thumbnail when
   * processing produced one.
   *
   * Scoped to the uploader on purpose: this lifecycle view answers “what did I
   * upload, and where has it got to?” The governed methods below answer the
   * separate workspace-wide questions under their own server authorization.
   */
  listUploadedBy(input: ListUploadedAssetsInput): Promise<UploadedAsset[]>;
  /** Oldest first, so a newer upload cannot starve an earlier decision. */
  listReviewCandidates(input: {
    readonly limit: number;
  }): Promise<LibraryReviewCandidate[]>;
  /** Newest approval first: this is the governed Library, not upload history. */
  listApprovedReferences(input: {
    readonly limit: number;
  }): Promise<ApprovedLibraryReference[]>;
}

export type AssetReviewResult =
  | { readonly status: "approved" | "rejected" }
  | { readonly status: "not-candidate" }
  | { readonly status: "original-unavailable" };

export interface AssetReviewDao {
  decide(input: {
    readonly assetId: string;
    readonly actorUserId: string;
    readonly decision: AssetReviewDecision;
    readonly decidedAt: Date;
  }): Promise<AssetReviewResult>;
}

export type AssetGovernanceCommand = AssetGovernanceSubmission & {
  readonly actorUserId: string;
  readonly changedAt: Date;
};

export type AssetGovernanceResult =
  | { readonly status: "removed" | "superseded" }
  | { readonly status: "not-approved" }
  | { readonly status: "replacement-not-approved" }
  | { readonly status: "same-reference" };

export interface AssetGovernanceDao {
  change(input: AssetGovernanceCommand): Promise<AssetGovernanceResult>;
}

export interface AssetGovernanceEventOptions {
  /** Database tests use a reserved event namespace without changing behavior. */
  readonly eventTypeOverride?: OutboxEventType;
}
