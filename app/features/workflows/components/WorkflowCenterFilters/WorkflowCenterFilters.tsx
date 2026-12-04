import clsx from "clsx";
import { Link } from "react-router";

import {
  WORKFLOW_CENTER_FILTER_LABELS,
  WORKFLOW_CENTER_FILTERS,
  workflowCenterPath,
  type WorkflowCenterFilter,
} from "~/features/workflows/workflow-center-policy";

import type { WorkflowCenterFiltersProps } from "./WorkflowCenterFilters.types";

/**
 * The lifecycle filters the brief names for the Workflow Center (§6.5), as
 * links rather than client state so a filtered view survives refresh, can be
 * bookmarked, and is the same durable read the loader performs. Each link
 * carries how many loaded runs it would show.
 */
export function WorkflowCenterFilters({
  isVisible,
  current,
  counts,
}: WorkflowCenterFiltersProps) {
  if (!isVisible) return null;
  return (
    <nav aria-label="Workflow filters" className="flex flex-wrap gap-2">
      {WORKFLOW_CENTER_FILTERS.map((filter) => (
        <FilterLink
          key={filter}
          filter={filter}
          isCurrent={filter === current}
          count={counts[filter]}
        />
      ))}
    </nav>
  );
}

function FilterLink({
  filter,
  isCurrent,
  count,
}: {
  readonly filter: WorkflowCenterFilter;
  readonly isCurrent: boolean;
  readonly count: number;
}) {
  return (
    <Link
      to={workflowCenterPath(filter)}
      aria-current={isCurrent ? "page" : undefined}
      className={clsx(
        "cursor-pointer rounded-md border px-3 py-1.5 text-sm",
        isCurrent
          ? "border-foreground bg-foreground text-background"
          : "border-border hover:bg-muted",
      )}
    >
      {WORKFLOW_CENTER_FILTER_LABELS[filter]} ({count})
    </Link>
  );
}
