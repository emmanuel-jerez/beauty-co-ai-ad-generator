import React from "react";

import { SafeAssetPreview } from "~/components/SafeAssetPreview/SafeAssetPreview";
import { formatByteSize } from "~/lib/format/byte-size";
import { formatUtcDateTime } from "~/lib/format/utc-date-time";

import type { IngestedAsset } from "../AssetIngestionList.types";
import {
  getAssetStatusPresentation,
  PROCESSING_STATUS_LABELS,
  REFERENCE_STATUS_LABELS,
} from "../asset-status-copy";
import { AssetStatusBadge } from "./AssetStatusBadge";

export interface AssetIngestionCardProps {
  readonly asset: IngestedAsset;
}

export function AssetIngestionCard({
  asset,
}: AssetIngestionCardProps): React.ReactElement {
  const status = getAssetStatusPresentation(
    asset.processingStatus,
    asset.referenceStatus,
  );

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <SafeAssetPreview
        preview={asset.preview}
        status={asset.processingStatus}
        filename={asset.filename}
      />
      <div className="flex items-start justify-between gap-2">
        <h3
          title={asset.filename}
          className="truncate text-sm font-medium text-foreground"
        >
          {asset.filename}
        </h3>
        <AssetStatusBadge
          processingStatus={asset.processingStatus}
          referenceStatus={asset.referenceStatus}
        />
      </div>
      <p className="text-xs text-muted-foreground">{status.explanation}</p>
      <AssetRejectionReason reason={asset.rejectionReason} />
      <dl className="flex flex-col gap-1 text-xs text-muted-foreground">
        <div className="flex justify-between gap-2">
          <dt>Uploaded</dt>
          <dd>
            <time dateTime={asset.uploadedAt}>
              {formatUtcDateTime(asset.uploadedAt)}
            </time>
          </dd>
        </div>
        <AssetSizeRow sizeInBytes={asset.sizeInBytes} />
        <div className="flex justify-between gap-2">
          <dt>Processing</dt>
          <dd>{PROCESSING_STATUS_LABELS[asset.processingStatus]}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Library</dt>
          <dd>{REFERENCE_STATUS_LABELS[asset.referenceStatus]}</dd>
        </div>
      </dl>
    </li>
  );
}

interface AssetRejectionReasonProps {
  readonly reason: string | null;
}

/**
 * Why the pipeline refused the file. `rejected` is terminal (invariant 3), so
 * this is the last thing the workspace will ever say about these bytes — which
 * is why the recorded reason is shown rather than a generic failure line.
 */
function AssetRejectionReason({
  reason,
}: AssetRejectionReasonProps): React.ReactElement | null {
  if (reason === null) return null;

  return (
    <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
      {reason}
    </p>
  );
}

interface AssetSizeRowProps {
  readonly sizeInBytes: number | null;
}

/**
 * The measured size of the original, which the completion callback records. An
 * asset still `uploading` has no measured size yet, and showing a zero there
 * would be inventing one.
 */
function AssetSizeRow({
  sizeInBytes,
}: AssetSizeRowProps): React.ReactElement | null {
  if (sizeInBytes === null) return null;

  return (
    <div className="flex justify-between gap-2">
      <dt>Size</dt>
      <dd>{formatByteSize(sizeInBytes)}</dd>
    </div>
  );
}
