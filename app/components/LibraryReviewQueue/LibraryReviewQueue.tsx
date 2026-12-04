import { ClipboardCheck } from "lucide-react";
import React from "react";

import type {
  LibraryReviewCandidateView,
  LibraryReviewQueueProps,
} from "./LibraryReviewQueue.types";
import { ReviewCandidateCard } from "./components/ReviewCandidateCard";

export function LibraryReviewQueue({
  candidates,
  isVisible,
}: LibraryReviewQueueProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <section
      aria-labelledby="library-review-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="library-review-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Awaiting review
        </h2>
        <p className="text-sm text-muted-foreground">
          Approving is the explicit action that makes a validated reference
          permanent. Declining keeps it out of the governed Library.
        </p>
      </div>
      <LibraryReviewEmptyState isVisible={candidates.length === 0} />
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {candidates.map((candidate: LibraryReviewCandidateView) => (
          <ReviewCandidateCard key={candidate.id} candidate={candidate} />
        ))}
      </ul>
    </section>
  );
}

interface LibraryReviewEmptyStateProps {
  readonly isVisible: boolean;
}

function LibraryReviewEmptyState({
  isVisible,
}: LibraryReviewEmptyStateProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <ClipboardCheck
        aria-hidden="true"
        className="size-6 text-muted-foreground"
      />
      <p className="text-sm text-muted-foreground">
        No references are waiting for a decision.
      </p>
    </div>
  );
}
