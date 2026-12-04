import type { AdGalleryFile } from "../AdOutputGallery.types";

/**
 * The private generated rasters of one item. A file renders only through the
 * exact-path, short-lived URL the loader minted; the caption names the
 * dimensions, safe raster format, and when that link stops working, because
 * the URL is transport and the temporary output behind it is what persists.
 */
export function AdItemImages({
  position,
  files,
  expected,
}: {
  readonly position: number;
  readonly files: readonly AdGalleryFile[];
  readonly expected: boolean;
}) {
  if (files.length === 0) {
    if (!expected) return null;
    return (
      <p className="text-sm text-muted-foreground">
        No private image is currently readable for this item.
      </p>
    );
  }
  return (
    <div className="grid gap-3">
      {files.map((file) => (
        <figure key={file.id} className="grid gap-1">
          <img
            src={file.read.url}
            width={file.pixelWidth}
            height={file.pixelHeight}
            alt={`Generated image for item ${String(position)}`}
            className="h-auto w-full rounded-md border border-border"
          />
          <figcaption className="text-xs text-muted-foreground">
            {String(file.pixelWidth)}×{String(file.pixelHeight)} ·{" "}
            {file.contentType} · private link valid until{" "}
            {new Date(file.read.validUntil).toUTCString()}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
