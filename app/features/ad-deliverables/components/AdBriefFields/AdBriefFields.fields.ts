import {
  fieldLabelsFrom,
  type RequestFieldLabels,
} from "~/features/text-deliverables/request-issues";

/**
 * The TOF/BOF brief's fields (product brief §7.2), keyed by what the form
 * submits and spelled exactly as their visible labels, so validation
 * feedback names a refused field the way the page does.
 */
export const AD_BRIEF_FIELDS = {
  outputMode: "Output mode",
  quantity: "Quantity",
  placements: "Placements",
  styleDirection: "Visual style direction (optional)",
  layoutDirection: "Layout direction (optional)",
  offer: "Offer (optional)",
  callToAction: "Call to action",
  requiredBadges: "Required badges (one per line)",
  requiredClaims: "Required claims (one per line)",
  prohibitedClaims: "Prohibited claims (one per line)",
  textOverlayRequirements: "Text overlay requirements (optional)",
} as const;

/** The words each placement row labels its inputs with, after "Placement N". */
const PLACEMENT_FIELD_LABELS: ReadonlyMap<string, string> = new Map([
  ["name", "name"],
  ["pixelWidth", "width"],
  ["pixelHeight", "height"],
  ["aspectRatio", "aspect ratio"],
]);

const flatLabels = fieldLabelsFrom(AD_BRIEF_FIELDS);

/**
 * Placements travel as one JSON field, so their issues arrive as
 * `placements.<index>.<field>`; those name the exact row input a person
 * sees ("Placement 2 height"), and everything else is a flat field.
 */
export const adBriefFieldLabels: RequestFieldLabels = (path) => {
  const [root, index, field] = path;
  if (root === "placements" && index !== undefined && /^\d+$/u.test(index)) {
    const position = String(Number(index) + 1);
    const fieldLabel =
      field === undefined ? undefined : PLACEMENT_FIELD_LABELS.get(field);
    return fieldLabel === undefined
      ? `Placement ${position}`
      : `Placement ${position} ${fieldLabel}`;
  }
  return flatLabels(path);
};
