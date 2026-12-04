import { fieldLabelsFrom } from "~/features/text-deliverables/request-issues";

/**
 * The creator brief's fields (product brief §7.3), keyed by what the form
 * submits and spelled exactly as their visible labels, so validation
 * feedback names a refused field the way the page does.
 */
export const CREATOR_BRIEF_FIELDS = {
  angle: "Angle",
  platform: "Platform",
  deliverableFormat: "Deliverable format",
  targetDurationSeconds: "Target duration (seconds)",
  deadlineAt: "Deadline",
  talkingPoints: "Talking points (one per line)",
  requiredShots: "Required shots (one per line)",
  requiredClaims: "Required claims (one per line)",
  prohibitedClaims: "Prohibited claims (one per line)",
  callToAction: "Call to action",
} as const;

export const creatorBriefFieldLabels = fieldLabelsFrom(CREATOR_BRIEF_FIELDS);
