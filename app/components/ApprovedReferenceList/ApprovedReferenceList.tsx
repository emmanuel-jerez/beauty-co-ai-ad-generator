import { Library } from "lucide-react";
import React from "react";

import type {
  ApprovedReferenceListProps,
  ApprovedReferenceView,
} from "./ApprovedReferenceList.types";
import { ApprovedReferenceCard } from "./components/ApprovedReferenceCard";
import { useImageRepresentationRevalidation } from "./hooks/useImageRepresentationRevalidation";

export function ApprovedReferenceList({
  references,
  canGovern,
}: ApprovedReferenceListProps): React.ReactElement {
  useImageRepresentationRevalidation(references);

  return (
    <section
      aria-labelledby="approved-library-heading"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="approved-library-heading"
          className="text-lg font-semibold tracking-tight"
        >
          Approved references
        </h2>
        <p className="text-sm text-muted-foreground">
          These approved, permanent references are available to generation
          workspaces. Their AI preparation status appears on each reference.
        </p>
      </div>
      <ApprovedReferenceEmptyState isVisible={references.length === 0} />
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {references.map((reference: ApprovedReferenceView) => (
          <ApprovedReferenceCard
            key={reference.id}
            reference={reference}
            canGovern={canGovern}
            replacementOptions={references.filter(
              (candidate) => candidate.id !== reference.id,
            )}
          />
        ))}
      </ul>
    </section>
  );
}

interface ApprovedReferenceEmptyStateProps {
  readonly isVisible: boolean;
}

function ApprovedReferenceEmptyState({
  isVisible,
}: ApprovedReferenceEmptyStateProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <Library aria-hidden="true" className="size-6 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">
        No references have been approved yet.
      </p>
    </div>
  );
}
