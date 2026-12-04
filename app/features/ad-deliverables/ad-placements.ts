import type { GenerationPlacement } from "~/schemas/generation";

/**
 * One placement row as the browser holds it while the person types. Strings,
 * not numbers: the shared placement schema is the only validation authority,
 * and the browser must hand it exactly what was typed rather than a guess.
 */
export interface PlacementDraft {
  readonly name: string;
  readonly pixelWidth: string;
  readonly pixelHeight: string;
  readonly aspectRatio: string;
}

export const EMPTY_PLACEMENT_DRAFT: PlacementDraft = {
  name: "",
  pixelWidth: "",
  pixelHeight: "",
  aspectRatio: "",
};

/**
 * The hidden `placements` field's JSON value. Blank fields are omitted so the
 * schema sees an absent dimension as absent; a typed-but-unparseable number
 * becomes `null` in JSON and fails the schema's integer check, so nothing here
 * quietly repairs input the server should refuse.
 */
export function placementDraftsToSubmission(
  drafts: readonly PlacementDraft[],
): readonly Record<string, string | number>[] {
  return drafts.map((draft) => ({
    name: draft.name.trim(),
    ...optionalNumber("pixelWidth", draft.pixelWidth),
    ...optionalNumber("pixelHeight", draft.pixelHeight),
    ...(draft.aspectRatio.trim() === ""
      ? {}
      : { aspectRatio: draft.aspectRatio.trim() }),
  }));
}

function optionalNumber(key: string, value: string): Record<string, number> {
  const trimmed = value.trim();
  return trimmed === "" ? {} : { [key]: Number(trimmed) };
}

/** "Meta feed · 1080×1350 px · 4:5" — the placement as a person reads it. */
export function describeAdPlacement(placement: GenerationPlacement): string {
  const parts = [placement.name];
  if (
    placement.pixelWidth !== undefined &&
    placement.pixelHeight !== undefined
  ) {
    parts.push(
      `${String(placement.pixelWidth)}×${String(placement.pixelHeight)} px`,
    );
  }
  if (placement.aspectRatio !== undefined) parts.push(placement.aspectRatio);
  return parts.join(" · ");
}
