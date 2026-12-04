import React from "react";

import type { AssetUploaderProps } from "./AssetUploader.types";
import { AssetDropZone } from "./components/AssetDropZone";
import { AssetUploadQueueList } from "./components/AssetUploadQueueList";
import { useAssetUploadQueue } from "./hooks/useAssetUploadQueue";

/**
 * Where a reference file enters the product.
 *
 * The panel composes three things and owns none of them: the picker, the queue
 * of transfers this tab is performing, and the storage seam that actually moves
 * the bytes. What happens to a file after it lands is not shown here at all —
 * that is the asset's own lifecycle, and the ingestion list is where it is read.
 */
export function AssetUploader({
  policy,
  purpose = "library_reference",
  heading = "Add references",
  description = "Files go straight into private quarantine storage. Nothing is usable as a reference until processing has validated it and someone has approved it.",
  onUploadSettled,
}: AssetUploaderProps): React.ReactElement {
  const queue = useAssetUploadQueue({ policy, purpose, onUploadSettled });

  return (
    <section
      aria-labelledby="asset-uploader-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="asset-uploader-heading"
          className="text-lg font-semibold tracking-tight"
        >
          {heading}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <AssetDropZone policy={policy} onFilesSelected={queue.start} />
      <AssetUploadQueueList
        uploads={queue.uploads}
        onClearSettled={queue.clearSettled}
      />
    </section>
  );
}
