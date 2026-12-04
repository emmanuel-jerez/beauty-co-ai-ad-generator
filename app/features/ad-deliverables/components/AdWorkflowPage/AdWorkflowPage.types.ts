import type { AdDeliverableKind } from "../../ad-deliverables.types";
import type { AdWorkflowPageData } from "../../ad-workflow-route.server";
import type { AdActionData } from "../../ad-workspace-action.server";

export interface AdWorkflowPageProps {
  readonly kind: AdDeliverableKind;
  readonly loaderData: AdWorkflowPageData;
  readonly actionData: AdActionData | undefined;
}
