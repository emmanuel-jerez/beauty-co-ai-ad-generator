import type { AssetProcessingStatus } from "~/schemas/asset";

/** A short-lived URL for one safe raster derivative. */
export interface SafeAssetPreviewImage {
  readonly url: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

export interface SafeAssetPreviewProps {
  readonly preview: SafeAssetPreviewImage | null;
  readonly status: AssetProcessingStatus;
  readonly filename: string;
}
