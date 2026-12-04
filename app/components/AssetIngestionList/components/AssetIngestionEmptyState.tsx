import { Images } from "lucide-react";
import React from "react";

export interface AssetIngestionEmptyStateProps {
  readonly isVisible: boolean;
}

export function AssetIngestionEmptyState({
  isVisible,
}: AssetIngestionEmptyStateProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <Images aria-hidden="true" className="size-6 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">
        Nothing uploaded yet. Files you add appear here with their processing
        state.
      </p>
    </div>
  );
}
