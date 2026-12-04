import type {
  AdDeliverableDescriptor,
  AdDeliverableKind,
} from "./ad-deliverables.types";

/**
 * The words and paths the two ad slices differ by (product brief §7.2). The
 * paths are the ones `app/routes.ts` registers, so recent-run links,
 * post-commit redirects, and the Workflow Center's deep links agree;
 * `app/features/workflows/workflow-deliverables.test.ts` holds them equal.
 * The copy describes the creator's task and outcome rather than the run's
 * internals.
 */
export const AD_DELIVERABLES: Readonly<
  Record<AdDeliverableKind, AdDeliverableDescriptor>
> = {
  tof_ad: {
    kind: "tof_ad",
    label: "Top-of-funnel ad",
    path: "/tof-ad",
    workspaceDescription:
      "Set the campaign context, describe the awareness-stage ad you want, and add the product visuals and benchmark ads it should learn from. Copy and images are produced in the background as a run you can follow.",
    briefSummary:
      "Choose what to produce and how many, name the placements each item is made for, then give the offer, call to action, claims, and visual direction.",
    sourceGuidance:
      "Add approved product photography to feature, brand assets to respect, and benchmark ads to learn from. References guide the look and tone; the campaign context and brief decide what the ad says.",
  },
  bof_ad: {
    kind: "bof_ad",
    label: "Bottom-of-funnel ad",
    path: "/bof-ad",
    workspaceDescription:
      "Set the campaign context, describe the conversion-stage ad you want, and add the product visuals and benchmark ads it should learn from. Copy and images are produced in the background as a run you can follow.",
    briefSummary:
      "Choose what to produce and how many, name the placements each item is made for, then give the offer, call to action, claims, and visual direction.",
    sourceGuidance:
      "Add the approved product photography the ad must feature, brand assets to respect, and benchmark conversion ads to learn from. References guide the look and tone; the campaign context and brief decide what the ad says.",
  },
};

export function adWorkflowPath(
  kind: AdDeliverableKind,
  workflowId: string,
): string {
  return `${AD_DELIVERABLES[kind].path}/${workflowId}`;
}

export function isAdDeliverableKind(value: string): value is AdDeliverableKind {
  return value === "tof_ad" || value === "bof_ad";
}
