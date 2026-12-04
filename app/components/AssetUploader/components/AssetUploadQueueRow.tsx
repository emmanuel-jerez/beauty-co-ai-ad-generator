import clsx from "clsx";
import React from "react";

import { formatByteSize } from "~/lib/format/byte-size";

import type { AssetUpload, AssetUploadPhase } from "../AssetUploader.types";

/**
 * What each phase is called, and how it reads.
 *
 * `uploaded` deliberately does not say "ready": the bytes have arrived in the
 * private quarantine prefix and nothing has looked at them yet (invariant 3).
 * The ingestion list below is where the asset's own state is read.
 */
const PHASE_LABELS = {
  uploading: "Sending",
  uploaded: "Sent to quarantine",
  failed: "Not sent",
} as const satisfies Record<AssetUploadPhase, string>;

const PHASE_TONES = {
  uploading: "text-muted-foreground",
  uploaded: "text-foreground",
  failed: "text-destructive",
} as const satisfies Record<AssetUploadPhase, string>;

export interface AssetUploadQueueRowProps {
  readonly upload: AssetUpload;
}

export function AssetUploadQueueRow({
  upload,
}: AssetUploadQueueRowProps): React.ReactElement {
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="truncate text-sm font-medium text-foreground">
          {upload.filename}
        </span>
        <span
          className={clsx(
            "shrink-0 text-xs font-medium",
            PHASE_TONES[upload.phase],
          )}
        >
          {PHASE_LABELS[upload.phase]}
        </span>
      </div>
      <span className="text-xs text-muted-foreground">
        {formatByteSize(upload.sizeInBytes)}
      </span>
      <AssetUploadFailure error={upload.error} />
    </li>
  );
}

interface AssetUploadFailureProps {
  readonly error: string | null;
}

function AssetUploadFailure({
  error,
}: AssetUploadFailureProps): React.ReactElement | null {
  if (error === null) return null;

  return (
    <p className="text-xs text-destructive" role="alert">
      {error}
    </p>
  );
}
