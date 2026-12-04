import type { WorkflowCenterFilter } from "~/features/workflows/workflow-center-policy";

export interface WorkflowCenterFiltersProps {
  readonly isVisible: boolean;
  readonly current: WorkflowCenterFilter;
  readonly counts: Readonly<Record<WorkflowCenterFilter, number>>;
}
