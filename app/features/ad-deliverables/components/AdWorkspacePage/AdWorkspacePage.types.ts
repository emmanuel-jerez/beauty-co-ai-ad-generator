import type { AdDeliverableKind } from "../../ad-deliverables.types";
import type { AdActionData } from "../../ad-workspace-action.server";
import type { AdWorkspacePageData } from "../../ad-workspace.server";

export interface AdWorkspacePageProps {
  readonly kind: AdDeliverableKind;
  readonly loaderData: AdWorkspacePageData;
  readonly actionData: AdActionData | undefined;
}
