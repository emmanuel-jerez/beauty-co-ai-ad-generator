import type { GenerationSourcePurpose } from "~/schemas/generation";

import type { GenerationSourceUploadRow } from "../GenerationSourcesSection.types";
import { uploadStatusLabel } from "../source-copy";
import { SourceOptionRow } from "./SourceOptionRow";

/**
 * This person's temporary uploads not yet committed to a run. A file is
 * selectable only once processing has made it ready (invariant 3); until
 * then its row shows the state and keeps Add disabled.
 */
export function WorkflowUploadOptions({
  rows,
  defaultPurpose,
  onAdd,
}: {
  readonly rows: readonly GenerationSourceUploadRow[];
  readonly defaultPurpose: GenerationSourcePurpose;
  readonly onAdd: (
    row: GenerationSourceUploadRow,
    purpose: GenerationSourcePurpose,
  ) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-medium">Temporary uploads</h4>
      <p className="text-xs text-muted-foreground">
        A file can be added once it has been checked and is ready.
      </p>
      <ul aria-label="Temporary uploads" className="grid gap-2">
        {rows.map((row) => (
          <SourceOptionRow
            key={row.id}
            name={row.name}
            detail={uploadStatusLabel(row.processingStatus)}
            defaultPurpose={defaultPurpose}
            disabled={row.processingStatus !== "ready"}
            onAdd={(purpose) => onAdd(row, purpose)}
          />
        ))}
      </ul>
    </div>
  );
}
