import clsx from "clsx";

import {
  isActiveWorkflowStatus,
  isUnsuccessfulTerminalStatus,
} from "~/features/workflows/workflow-center-policy";

/**
 * The persisted lifecycle status, spelled the way every run page spells it,
 * plus the retrying fact when a terminal run's latest retry is still active.
 * Colour is a hint; the words carry the meaning.
 */
export function WorkflowStatusBadge({
  status,
  retrying,
}: {
  readonly status: string;
  readonly retrying: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={clsx("rounded-md border px-2 py-0.5 text-xs font-medium", {
          "border-border bg-muted": isActiveWorkflowStatus(status),
          "border-destructive/40 text-destructive":
            isUnsuccessfulTerminalStatus(status),
          "border-border": status === "completed",
        })}
      >
        {status}
      </span>
      <RetryingBadge isVisible={retrying} />
    </div>
  );
}

function RetryingBadge({ isVisible }: { readonly isVisible: boolean }) {
  if (!isVisible) return null;
  return (
    <span className="rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium">
      Retrying
    </span>
  );
}
