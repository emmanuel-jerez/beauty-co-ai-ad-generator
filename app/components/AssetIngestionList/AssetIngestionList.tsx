import React from "react";

import type {
  AssetIngestionListProps,
  IngestedAsset,
} from "./AssetIngestionList.types";
import { AssetIngestionCard } from "./components/AssetIngestionCard";
import { AssetIngestionEmptyState } from "./components/AssetIngestionEmptyState";
import { useIngestionRevalidation } from "./hooks/useIngestionRevalidation";

/**
 * What happened to the files this person uploaded.
 *
 * The list keeps itself current: the states it shows are changed by a scheduled
 * pipeline rather than by anything this tab did, so a list that only reflected
 * the moment it was rendered would be wrong within seconds of an upload
 * (product brief §10 requires the UI to expose the whole lifecycle, not the
 * first frame of it).
 */
export function AssetIngestionList({
  assets,
}: AssetIngestionListProps): React.ReactElement {
  useIngestionRevalidation(assets);

  return (
    <section
      aria-labelledby="asset-ingestion-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="asset-ingestion-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Your uploads
        </h2>
        <p className="text-sm text-muted-foreground">
          Every file first moves through uploading, quarantined, and processing
          to ready or rejected. Ready files then await a separate Library
          decision: approved or declined. Only safe previews are shown.
        </p>
      </div>
      <AssetIngestionEmptyState isVisible={assets.length === 0} />
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {assets.map((asset: IngestedAsset) => (
          <AssetIngestionCard key={asset.id} asset={asset} />
        ))}
      </ul>
    </section>
  );
}
