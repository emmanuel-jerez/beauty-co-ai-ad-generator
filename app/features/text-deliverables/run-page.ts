import React from "react";
import { useRevalidator } from "react-router";

export const ACTIVE_RUN_STATUSES: readonly string[] = [
  "queued",
  "running",
  "cancel-requested",
];

/** How often an open run page re-reads durable progress while the run is active. */
export const RUN_PAGE_REVALIDATION_INTERVAL_MS = 3_000;

/**
 * Keep an open run page current from the durable read model while the run is
 * active. Progress is persisted state, so a refresh, a second tab, or a
 * terminated request shows the same truth this polling does.
 */
export function useActiveRunRevalidation(status: string): void {
  const { revalidate } = useRevalidator();
  const active = ACTIVE_RUN_STATUSES.includes(status);
  React.useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(
      () => void revalidate(),
      RUN_PAGE_REVALIDATION_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, [active, revalidate]);
}

/**
 * The one accepted output the read model publishes, when the run completed
 * and its temporary output is still readable. The read model already withheld
 * outputs of cancelled, failed, and expired runs. Structural on purpose, so
 * the full read-model rows and focused test rows both qualify.
 */
export function acceptedOutputOf<
  Attempt extends { readonly id: string; readonly status: string },
  Output extends { readonly generationAttemptId: string },
>(readModel: {
  readonly attempts: readonly Attempt[];
  readonly outputs: readonly Output[];
}): { readonly attempt: Attempt; readonly output: Output } | undefined {
  const attempt = readModel.attempts.find((one) => one.status === "accepted");
  if (attempt === undefined) return undefined;
  const output = readModel.outputs.find(
    (one) => one.generationAttemptId === attempt.id,
  );
  return output === undefined ? undefined : { attempt, output };
}
