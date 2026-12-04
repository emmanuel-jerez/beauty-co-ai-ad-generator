import type { WorkflowBusinessStatus } from "~/schemas/workflow";

/**
 * The persisted run lifecycle in the words a creator reads. Exhaustive by
 * construction: a status added to the shared vocabulary is a type error here
 * rather than a raw value on the page.
 */
const RUN_STATUS_LABELS = {
  queued: "Queued",
  running: "Running",
  "cancel-requested": "Cancelling",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
} as const satisfies Record<WorkflowBusinessStatus, string>;

const RUN_STATUS_LABEL_BY_STATUS: ReadonlyMap<string, string> = new Map(
  Object.entries(RUN_STATUS_LABELS),
);

/** The label for a persisted status; an unknown value is shown as itself. */
export function runStatusLabel(status: string): string {
  return RUN_STATUS_LABEL_BY_STATUS.get(status) ?? status;
}
