import React from "react";

import type { AssetUpload } from "../AssetUploader.types";
import { AssetUploadQueueRow } from "./AssetUploadQueueRow";

export interface AssetUploadQueueListProps {
  readonly uploads: readonly AssetUpload[];
  readonly onClearSettled: () => void;
}

export function AssetUploadQueueList({
  uploads,
  onClearSettled,
}: AssetUploadQueueListProps): React.ReactElement | null {
  if (uploads.length === 0) return null;

  const hasSettled: boolean = uploads.some(
    (upload: AssetUpload) => upload.phase !== "uploading",
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          This session
        </h3>
        <ClearSettledButton isVisible={hasSettled} onClear={onClearSettled} />
      </div>
      <ul className="flex flex-col gap-2">
        {uploads.map((upload: AssetUpload) => (
          <AssetUploadQueueRow key={upload.id} upload={upload} />
        ))}
      </ul>
    </div>
  );
}

interface ClearSettledButtonProps {
  readonly isVisible: boolean;
  readonly onClear: () => void;
}

function ClearSettledButton({
  isVisible,
  onClear,
}: ClearSettledButtonProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <button
      type="button"
      onClick={onClear}
      className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      Clear finished
    </button>
  );
}
