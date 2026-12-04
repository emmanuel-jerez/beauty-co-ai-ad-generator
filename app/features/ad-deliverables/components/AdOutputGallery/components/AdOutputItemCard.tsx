import type {
  AdBriefContext,
  AdOutputItem,
} from "../../../ad-deliverables.types";
import {
  adOutputModeExpectsImages,
  adPlacementNamed,
} from "../../../ad-output-items";
import { describeAdPlacement } from "../../../ad-placements";
import type { AdGalleryFile } from "../AdOutputGallery.types";
import { AdItemCopy } from "./AdItemCopy";
import { AdItemImages } from "./AdItemImages";

export function AdOutputItemCard({
  position,
  item,
  brief,
  files,
}: {
  readonly position: number;
  readonly item: AdOutputItem;
  readonly brief: AdBriefContext;
  readonly files: readonly AdGalleryFile[];
}) {
  const placement = adPlacementNamed(brief, item.placementName);
  return (
    <li className="grid gap-3 rounded-md border border-border p-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">Item {position}</span>
        <span className="text-muted-foreground">
          {placement === undefined
            ? (item.placementName ?? "No placement recorded")
            : describeAdPlacement(placement)}
        </span>
      </header>
      <AdItemImages
        position={position}
        files={files}
        expected={adOutputModeExpectsImages(brief.outputMode)}
      />
      <AdItemCopy copy={item.copy} imageDirection={item.imageDirection} />
    </li>
  );
}
