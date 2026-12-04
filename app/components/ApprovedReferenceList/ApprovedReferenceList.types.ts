import type { SafeAssetPreviewImage } from "~/components/SafeAssetPreview/SafeAssetPreview.types";
import type { ImageAiReadiness } from "~/schemas/image-representation";

export interface ApprovedReferenceView {
  readonly id: string;
  readonly filename: string;
  readonly approvedAt: string;
  readonly aiReadiness: ImageAiReadiness;
  readonly sizeInBytes: number | null;
  readonly owner: {
    readonly displayName: string | null;
    readonly email: string;
  };
  readonly preview: SafeAssetPreviewImage | null;
}

export interface ApprovedReferenceListProps {
  readonly references: readonly ApprovedReferenceView[];
  readonly canGovern: boolean;
}
