import type { GenerationSourcePurpose } from "~/schemas/generation";

import type {
  GenerationSourceSearchFeedback,
  GenerationSourceSearchResult,
} from "../GenerationSourcesSection.types";
import { searchMatchLabel } from "../source-copy";
import { SourceOptionRow } from "./SourceOptionRow";

/**
 * What an authorized Library search returned: matching approved references
 * to add, an authored reason the search could not run, or a plain "nothing
 * matched". Search hits are evidence for the choice, never authorization —
 * the server reauthorizes every selected reference at commit.
 */
export function SourceSearchResults({
  feedback,
  defaultPurpose,
  onAdd,
}: {
  readonly feedback: GenerationSourceSearchFeedback | undefined;
  readonly defaultPurpose: GenerationSourcePurpose;
  readonly onAdd: (
    result: GenerationSourceSearchResult,
    purpose: GenerationSourcePurpose,
  ) => void;
}) {
  if (feedback === undefined || feedback.intent !== "search") return null;
  if (!feedback.success) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {feedback.error}
      </p>
    );
  }
  if (feedback.results.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        No approved references matched that search.
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-medium">Search results</h4>
      <ul aria-label="Search results" className="grid gap-2">
        {feedback.results.map((row) => (
          <SourceOptionRow
            key={row.assetId}
            name={row.name}
            detail={searchMatchLabel(row.score)}
            defaultPurpose={defaultPurpose}
            onAdd={(purpose) => onAdd(row, purpose)}
          />
        ))}
      </ul>
    </div>
  );
}
