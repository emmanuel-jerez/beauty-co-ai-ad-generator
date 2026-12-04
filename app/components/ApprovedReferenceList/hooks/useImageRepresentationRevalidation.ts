import React from "react";
import { useRevalidator } from "react-router";

import type { ApprovedReferenceView } from "../ApprovedReferenceList.types";

export const IMAGE_REPRESENTATION_POLL_INTERVAL_MS = 15_000;

/** Keep externally processed enrichment state current while work is pending. */
export function useImageRepresentationRevalidation(
  references: readonly ApprovedReferenceView[],
): void {
  const { revalidate } = useRevalidator();
  const hasPending = references.some(
    (reference) => reference.aiReadiness === "pending",
  );

  React.useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void revalidate();
    }, IMAGE_REPRESENTATION_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasPending, revalidate]);
}
