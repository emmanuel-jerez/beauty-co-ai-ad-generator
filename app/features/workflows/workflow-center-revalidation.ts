import React from "react";
import { useRevalidator } from "react-router";

import { RUN_PAGE_REVALIDATION_INTERVAL_MS } from "~/features/text-deliverables/run-page";

/**
 * Keep the Workflow Center current from the durable read model while any
 * listed run is still active, at the same cadence the run pages use. Progress
 * is persisted state, so a refresh, a second tab, or a terminated request
 * shows the same truth this polling does; once every listed run is terminal
 * the page stops asking.
 */
export function useWorkflowCenterRevalidation(hasActiveRuns: boolean): void {
  const { revalidate } = useRevalidator();
  React.useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = window.setInterval(
      () => void revalidate(),
      RUN_PAGE_REVALIDATION_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, [hasActiveRuns, revalidate]);
}
