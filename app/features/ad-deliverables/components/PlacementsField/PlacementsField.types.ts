import type { PlacementDraft } from "../../ad-placements";

export interface PlacementDraftRowProps {
  /** One-based position, for the row's accessible names. */
  readonly position: number;
  readonly draft: PlacementDraft;
  readonly removable: boolean;
  readonly onChange: (draft: PlacementDraft) => void;
  readonly onRemove: () => void;
}
