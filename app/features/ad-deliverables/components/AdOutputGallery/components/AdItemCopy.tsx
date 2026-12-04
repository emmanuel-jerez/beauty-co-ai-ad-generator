import type { AdOutputItem } from "../../../ad-deliverables.types";

/** One item's real ad copy and the image direction its raster was produced from. */
export function AdItemCopy({
  copy,
  imageDirection,
}: {
  readonly copy: AdOutputItem["copy"];
  readonly imageDirection: AdOutputItem["imageDirection"];
}) {
  return (
    <div className="grid gap-2 text-sm">
      {copy === undefined ? null : (
        <div className="grid gap-1">
          <h4 className="text-base font-semibold">{copy.headline}</h4>
          <p className="whitespace-pre-wrap leading-6">{copy.primaryText}</p>
          {copy.description === undefined ? null : (
            <p className="text-muted-foreground">{copy.description}</p>
          )}
          <p className="font-medium">{copy.callToAction}</p>
          {copy.overlayText === undefined ? null : (
            <p className="text-xs text-muted-foreground">
              Overlay text: {copy.overlayText}
            </p>
          )}
        </div>
      )}
      {imageDirection === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          Image direction: {imageDirection}
        </p>
      )}
    </div>
  );
}
