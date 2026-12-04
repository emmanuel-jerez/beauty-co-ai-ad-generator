import type { GenerationSourcePurpose } from "~/schemas/generation";

import type { GenerationSourceLibraryRow } from "../GenerationSourcesSection.types";
import { SourceOptionRow } from "./SourceOptionRow";

/** The approved Library references a person may pick exactly. */
export function LibraryReferenceOptions({
  rows,
  defaultPurpose,
  onAdd,
}: {
  readonly rows: readonly GenerationSourceLibraryRow[];
  readonly defaultPurpose: GenerationSourcePurpose;
  readonly onAdd: (
    row: GenerationSourceLibraryRow,
    purpose: GenerationSourcePurpose,
  ) => void;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No approved references yet. Files approved in the Library appear here.
      </p>
    );
  }
  return (
    <div className="grid gap-2">
      <h4 className="text-sm font-medium">Approved references</h4>
      <ul aria-label="Approved Library references" className="grid gap-2">
        {rows.map((row) => (
          <SourceOptionRow
            key={row.id}
            name={row.name}
            defaultPurpose={defaultPurpose}
            onAdd={(purpose) => onAdd(row, purpose)}
          />
        ))}
      </ul>
    </div>
  );
}
