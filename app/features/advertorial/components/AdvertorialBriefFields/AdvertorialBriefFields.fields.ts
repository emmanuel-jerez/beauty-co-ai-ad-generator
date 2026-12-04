import { fieldLabelsFrom } from "~/features/text-deliverables/request-issues";

/**
 * The advertorial brief's fields (product brief §7.1), keyed by what the form
 * submits and spelled exactly as their visible labels, so validation
 * feedback names a refused field the way the page does.
 */
export const ADVERTORIAL_BRIEF_FIELDS = {
  angle: "Angle",
  offer: "Offer (optional)",
  structure: "Structure (optional)",
  targetWordCount: "Target word count (optional)",
  supportingClaims: "Supporting claims (one per line)",
  restrictions: "Restrictions (one per line)",
} as const;

export const advertorialBriefFieldLabels = fieldLabelsFrom(
  ADVERTORIAL_BRIEF_FIELDS,
);
