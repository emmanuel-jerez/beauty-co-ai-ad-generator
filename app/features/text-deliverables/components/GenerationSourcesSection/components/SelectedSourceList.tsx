import { GENERATION_MAX_SOURCES } from "~/schemas/generation";

import type { SelectedSourceView } from "../GenerationSourcesSection.types";

/**
 * What the run will read, in one place: every picked asset and the pasted
 * text, each named and removable. The count is against the request ceiling
 * the shared schema enforces at commit.
 */
export function SelectedSourceList({
  sources,
}: {
  readonly sources: readonly SelectedSourceView[];
}) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">Selected for this run</h3>
        <p className="text-xs text-muted-foreground">
          {String(sources.length)} of up to {String(GENERATION_MAX_SOURCES)}
        </p>
      </div>
      <SelectedSourceItems sources={sources} />
    </div>
  );
}

function SelectedSourceItems({
  sources,
}: {
  readonly sources: readonly SelectedSourceView[];
}) {
  if (sources.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Nothing selected yet. The run will work from the campaign context and
        brief alone.
      </p>
    );
  }
  return (
    <ul aria-label="Selected sources" className="grid gap-1 text-sm">
      {sources.map((source) => (
        <li
          key={source.key}
          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2"
        >
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate font-medium" title={source.name}>
              {source.name}
            </span>
            <span className="text-xs text-muted-foreground">
              {source.detail}
            </span>
          </span>
          <button
            type="button"
            aria-label={`Remove ${source.name}`}
            className="cursor-pointer underline underline-offset-4"
            onClick={source.onRemove}
          >
            Remove
          </button>
        </li>
      ))}
    </ul>
  );
}
