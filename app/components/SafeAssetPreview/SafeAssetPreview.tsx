import clsx from "clsx";
import {
  Ban,
  ImageOff,
  LoaderCircle,
  ShieldAlert,
  UploadCloud,
} from "lucide-react";
import React from "react";

import type { AssetProcessingStatus } from "~/schemas/asset";

import type { SafeAssetPreviewProps } from "./SafeAssetPreview.types";

const PLACEHOLDER_ICONS = {
  uploading: UploadCloud,
  quarantined: ShieldAlert,
  processing: LoaderCircle,
  ready: ImageOff,
  rejected: Ban,
} as const satisfies Record<AssetProcessingStatus, typeof UploadCloud>;

const PLACEHOLDER_LINES = {
  uploading: "No preview yet.",
  quarantined: "No preview yet.",
  processing: "No preview yet.",
  ready: "No preview is available for this file.",
  rejected: "No preview was produced.",
} as const satisfies Record<AssetProcessingStatus, string>;

/**
 * The only place this application renders uploaded imagery, and it can only
 * render a derivative.
 *
 * The source is a short-lived URL the loader signed for a row in
 * `asset_derivatives`. Postgres pins that row to the previews prefix and a safe
 * raster format, while the storage boundary refuses to sign anything else. An
 * uploaded original therefore has no path to an image element (invariant 8).
 */
export function SafeAssetPreview({
  preview,
  status,
  filename,
}: SafeAssetPreviewProps): React.ReactElement {
  if (preview === null) {
    return <SafeAssetPreviewPlaceholder status={status} />;
  }

  return (
    <div className="flex aspect-4/3 items-center justify-center overflow-hidden rounded-lg bg-muted">
      <img
        src={preview.url}
        alt={`Safe preview of ${filename}`}
        width={preview.pixelWidth}
        height={preview.pixelHeight}
        loading="lazy"
        decoding="async"
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
}

interface SafeAssetPreviewPlaceholderProps {
  readonly status: AssetProcessingStatus;
}

function SafeAssetPreviewPlaceholder({
  status,
}: SafeAssetPreviewPlaceholderProps): React.ReactElement {
  const Icon = PLACEHOLDER_ICONS[status];

  return (
    <div className="flex aspect-4/3 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-4 text-center">
      <Icon
        aria-hidden="true"
        className={clsx("size-6 text-muted-foreground", {
          "animate-spin": status === "processing",
        })}
      />
      <p className="text-xs text-muted-foreground">
        {PLACEHOLDER_LINES[status]}
      </p>
    </div>
  );
}
