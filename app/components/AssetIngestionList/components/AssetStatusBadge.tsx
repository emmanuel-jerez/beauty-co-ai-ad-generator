import clsx from "clsx";
import React from "react";

import type {
  AssetProcessingStatus,
  AssetReferenceStatus,
} from "~/schemas/asset";

import {
  getAssetStatusPresentation,
  type AssetStatusTone,
} from "../asset-status-copy";

const STATUS_TONES = {
  neutral: "border-border bg-muted text-muted-foreground",
  active: "border-primary/30 bg-primary/10 text-primary",
  success:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  destructive: "border-destructive/30 bg-destructive/10 text-destructive",
} as const satisfies Record<AssetStatusTone, string>;

export interface AssetStatusBadgeProps {
  readonly processingStatus: AssetProcessingStatus;
  readonly referenceStatus: AssetReferenceStatus;
}

export function AssetStatusBadge({
  processingStatus,
  referenceStatus,
}: AssetStatusBadgeProps): React.ReactElement {
  const presentation = getAssetStatusPresentation(
    processingStatus,
    referenceStatus,
  );

  return (
    <span
      aria-label={`Overall status: ${presentation.label}`}
      className={clsx(
        "inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium",
        STATUS_TONES[presentation.tone],
      )}
    >
      {presentation.label}
    </span>
  );
}
