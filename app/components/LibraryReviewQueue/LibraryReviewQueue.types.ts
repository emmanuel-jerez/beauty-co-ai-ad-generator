import type { SafeAssetPreviewImage } from "~/components/SafeAssetPreview/SafeAssetPreview.types";

export interface LibraryReviewCandidateView {
  readonly id: string;
  readonly filename: string;
  readonly uploadedAt: string;
  readonly sizeInBytes: number | null;
  readonly owner: {
    readonly displayName: string | null;
    readonly email: string;
  };
  readonly preview: SafeAssetPreviewImage | null;
}

export interface LibraryReviewQueueProps {
  readonly candidates: readonly LibraryReviewCandidateView[];
  readonly isVisible: boolean;
}
