import React from "react";

import {
  EMPTY_PLACEMENT_DRAFT,
  placementDraftsToSubmission,
  type PlacementDraft,
} from "../../ad-placements";
import { PlacementDraftRow } from "./components/PlacementDraftRow";

/**
 * The output placements one ad request is produced for (product brief §7.2):
 * a named surface plus exact pixel dimensions, an aspect ratio, or both. The
 * rows are browser state, and the whole list travels as one hidden JSON field
 * the shared placement schema validates on the server — including the pair
 * rule, the ratio match, and unique names — so nothing here is a second
 * validation authority. There is always at least one row because the schema
 * requires at least one placement.
 */
export function PlacementsField() {
  const [drafts, setDrafts] = React.useState<PlacementDraft[]>([
    EMPTY_PLACEMENT_DRAFT,
  ]);

  const update = (index: number, draft: PlacementDraft) =>
    setDrafts((current) =>
      current.map((one, position) => (position === index ? draft : one)),
    );
  const remove = (index: number) =>
    setDrafts((current) =>
      current.length === 1
        ? current
        : current.filter((_, position) => position !== index),
    );

  return (
    <fieldset className="grid gap-2">
      <legend className="text-sm font-medium">Placements</legend>
      <p className="text-xs text-muted-foreground">
        Name each output surface and give exact pixel dimensions, an aspect
        ratio such as 4:5, or both. Every generated item is produced for exactly
        one of these placements.
      </p>
      <input
        type="hidden"
        name="placements"
        value={JSON.stringify(placementDraftsToSubmission(drafts))}
      />
      <ol aria-label="Placements" className="grid gap-2">
        {drafts.map((draft, index) => (
          <PlacementDraftRow
            key={index}
            position={index + 1}
            draft={draft}
            removable={drafts.length > 1}
            onChange={(next) => update(index, next)}
            onRemove={() => remove(index)}
          />
        ))}
      </ol>
      <button
        type="button"
        className="w-fit cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm"
        onClick={() =>
          setDrafts((current) => [...current, EMPTY_PLACEMENT_DRAFT])
        }
      >
        Add placement
      </button>
    </fieldset>
  );
}
