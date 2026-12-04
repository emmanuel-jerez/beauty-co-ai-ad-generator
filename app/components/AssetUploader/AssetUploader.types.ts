import type { StorageContentType } from "~/schemas/storage";
import type { UploadableAssetPurpose } from "~/schemas/storage";

/**
 * The limits the server enforces, restated for the picker.
 *
 * These are not a second policy: `app/lib/storage/storage-policy.ts` is
 * deliberately shared so the browser surface can name exactly what the prepare
 * route will accept. Checking here buys a useful message instead of a rejected
 * request; the enforcement is still server-side, and the upload grant itself
 * carries the same content type and ceiling into the store.
 */
export interface AssetUploadPolicy {
  readonly allowedContentTypes: readonly StorageContentType[];
  readonly maximumSizeInBytes: number;
}

export interface AssetUploaderProps {
  readonly policy: AssetUploadPolicy;
  readonly purpose?: UploadableAssetPurpose;
  readonly heading?: string;
  readonly description?: string;
  /**
   * Called once each file reaches a terminal phase, so the page can go and see
   * what the server now knows about it.
   */
  readonly onUploadSettled: (assetId?: string) => void;
}

/**
 * Where one selected file has got to in the browser.
 *
 * Deliberately not the asset lifecycle. These three phases describe the
 * transfer this tab is performing; `uploading → quarantined → processing →
 * ready / rejected` is the server's account of the same file, and the ingestion
 * list is where it is read. A finished transfer is `uploaded` and not `ready`,
 * because nothing about the bytes has been validated yet (invariant 3).
 */
export type AssetUploadPhase = "uploading" | "uploaded" | "failed";

export interface AssetUpload {
  readonly id: string;
  readonly filename: string;
  readonly sizeInBytes: number;
  readonly phase: AssetUploadPhase;
  /** The sentence to show a person. Present exactly when the phase is `failed`. */
  readonly error: string | null;
}
