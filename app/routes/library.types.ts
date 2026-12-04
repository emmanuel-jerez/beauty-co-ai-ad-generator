import type { IngestedAsset } from "~/components/AssetIngestionList/AssetIngestionList.types";
import type { AssetUploadPolicy } from "~/components/AssetUploader/AssetUploader.types";
import type { ApprovedReferenceView } from "~/components/ApprovedReferenceList/ApprovedReferenceList.types";
import type { LibraryReviewCandidateView } from "~/components/LibraryReviewQueue/LibraryReviewQueue.types";

/**
 * What the reference-library page sends the browser.
 *
 * Both halves are the components' own input contracts rather than shapes
 * invented here: the page's job is to satisfy them from the database and the
 * deployment's storage policy. Notice what is absent — no pathnames, no
 * checksum, no uploader identifier. A signed preview URL is the only storage
 * detail that crosses, and it authorizes exactly one re-encoded object for a
 * few minutes.
 */
export interface LibraryLoaderData {
  readonly assets: readonly IngestedAsset[];
  readonly approvedReferences: readonly ApprovedReferenceView[];
  readonly review: {
    readonly canReview: boolean;
    readonly candidates: readonly LibraryReviewCandidateView[];
  };
  readonly upload: AssetUploadPolicy;
}

export type LibraryActionData =
  | {
      readonly success: true;
      readonly status:
        | "approved"
        | "rejected"
        | "removed"
        | "superseded"
        | "image-representation-queued";
    }
  | { readonly success: false; readonly error: string };
