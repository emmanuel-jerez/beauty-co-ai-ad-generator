import { GenerationRequestPage } from "~/features/text-deliverables/components/GenerationRequestPage/GenerationRequestPage";

import { AD_DELIVERABLES, adWorkflowPath } from "../../ad-deliverable-copy";
import { AdBriefFields } from "../AdBriefFields/AdBriefFields";
import { adBriefFieldLabels } from "../AdBriefFields/AdBriefFields.fields";
import type { AdWorkspacePageProps } from "./AdWorkspacePage.types";

/**
 * The request page both ad deliverables share, differing only by the words
 * and paths of their descriptor and the §7.2 brief fields bounded by the
 * active policy's quantity ceiling. The shared request page owns the desktop
 * sequence, the sibling-form source picker, and validation feedback.
 */
export function AdWorkspacePage({
  kind,
  loaderData,
  actionData,
}: AdWorkspacePageProps) {
  const descriptor = AD_DELIVERABLES[kind];
  const lowerLabel = descriptor.label.toLowerCase();
  return (
    <GenerationRequestPage
      formId={`${kind}-request`}
      deliverable={{
        label: descriptor.label,
        lowerLabel,
        withArticle: `a ${lowerLabel}`,
        description: descriptor.workspaceDescription,
      }}
      workspace={loaderData}
      brief={{
        summary: descriptor.briefSummary,
        labels: adBriefFieldLabels,
        fields: <AdBriefFields quantityCeiling={loaderData.quantityCeiling} />,
      }}
      sources={{
        guidance: descriptor.sourceGuidance,
        defaultPurpose: "product_visual",
      }}
      runPathFor={(workflowId) => adWorkflowPath(kind, workflowId)}
      actionData={actionData}
    />
  );
}
