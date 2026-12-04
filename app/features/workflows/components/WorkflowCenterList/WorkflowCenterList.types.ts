import type { WorkflowCenterActionData } from "~/features/workflows/workflow-center-action.server";
import type {
  WorkflowCenterFilter,
  WorkflowCenterRow,
} from "~/features/workflows/workflow-center-policy";

export interface WorkflowCenterListProps {
  readonly rows: readonly WorkflowCenterRow[];
  /** Whether the owner has any workflows before the current filter is applied. */
  readonly hasAnyWorkflows: boolean;
  /** The filter that produced `rows`, so an empty list can say what is empty. */
  readonly filter: WorkflowCenterFilter;
  readonly actionData: WorkflowCenterActionData | undefined;
}

export interface WorkflowCenterRowProps {
  readonly row: WorkflowCenterRow;
  readonly actionData: WorkflowCenterActionData | undefined;
}
