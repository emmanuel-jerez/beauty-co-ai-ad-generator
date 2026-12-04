import type {
  AssetProcessingStatus,
  AssetReferenceStatus,
} from "~/schemas/asset";
import type { SafeAssetPreviewImage } from "~/components/SafeAssetPreview/SafeAssetPreview.types";

/**
 * A safe raster, as a URL the browser may load.
 *
 * The URL is short-lived and authorizes exactly one pathname (invariant 7), and
 * the pathname always belongs to a derivative the processing sandbox re-encoded
 * (invariant 8). `null` is the honest answer for every asset that has no
 * derivative yet, which is every asset that is not `ready`.
 */
export type AssetPreview = SafeAssetPreviewImage;

/** One uploaded file as the ingestion list shows it. */
export interface IngestedAsset {
  readonly id: string;
  readonly filename: string;
  /** ISO 8601, formatted for display in UTC so both renders agree. */
  readonly uploadedAt: string;
  readonly sizeInBytes: number | null;
  readonly processingStatus: AssetProcessingStatus;
  /** Why the pipeline refused it. Present exactly when `rejected`. */
  readonly rejectionReason: string | null;
  readonly referenceStatus: AssetReferenceStatus;
  readonly preview: AssetPreview | null;
}

export interface AssetIngestionListProps {
  readonly assets: readonly IngestedAsset[];
}
