import clsx from "clsx";
import { UploadCloud } from "lucide-react";
import React from "react";

import { formatByteSize } from "~/lib/format/byte-size";

import type { AssetUploadPolicy } from "../AssetUploader.types";
import { acceptAttribute, formatAcceptedTypes } from "../upload-policy-copy";

export interface AssetDropZoneProps {
  readonly policy: AssetUploadPolicy;
  readonly onFilesSelected: (files: readonly File[]) => void;
}

/**
 * The one control that puts a file into the pipeline.
 *
 * A native file input behind a label, plus the same drop target the label
 * covers. Native on purpose: the picker, its keyboard behaviour, and the drop
 * gesture are all things the browser already does correctly, and a
 * `pointerdown` handler over the top of them is how that stops being true
 * (decision D-P2-2).
 */
export function AssetDropZone({
  policy,
  onFilesSelected,
}: AssetDropZoneProps): React.ReactElement {
  const inputId: string = React.useId();
  const [isDraggingOver, setIsDraggingOver] = React.useState(false);

  const handleSelection = (event: React.ChangeEvent<HTMLInputElement>) => {
    const input: HTMLInputElement = event.currentTarget;
    onFilesSelected(Array.from(input.files ?? []));
    // Selecting the same file twice in a row is a real thing people do after a
    // failure, and an unchanged value fires no `change` event.
    input.value = "";
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    // Without this the browser navigates to the dropped file instead.
    event.preventDefault();
    setIsDraggingOver(true);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingOver(false);
    onFilesSelected(Array.from(event.dataTransfer.files));
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={handleDrop}
      className={clsx(
        "flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
        isDraggingOver
          ? "border-primary bg-primary/5"
          : "border-border bg-muted/30",
      )}
    >
      <UploadCloud
        aria-hidden="true"
        className="size-8 text-muted-foreground"
      />
      <div className="flex flex-col gap-1">
        <label
          htmlFor={inputId}
          className="cursor-pointer text-sm font-medium text-foreground underline decoration-dotted underline-offset-4"
        >
          Choose reference files
        </label>
        <p className="text-xs text-muted-foreground">
          or drop them here. {formatAcceptedTypes(policy.allowedContentTypes)},
          up to {formatByteSize(policy.maximumSizeInBytes)} each.
        </p>
      </div>
      <input
        id={inputId}
        type="file"
        multiple
        accept={acceptAttribute(policy)}
        onChange={handleSelection}
        className="sr-only"
      />
    </div>
  );
}
