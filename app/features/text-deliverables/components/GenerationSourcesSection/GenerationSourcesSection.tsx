import clsx from "clsx";
import React from "react";
import { useFetcher, useRevalidator } from "react-router";

import { AssetUploader } from "~/components/AssetUploader/AssetUploader";
import {
  generationSourceSelectionSchema,
  type GenerationSourcePurpose,
  type GenerationSourceSelection,
} from "~/schemas/generation";

import { LibraryReferenceOptions } from "./components/LibraryReferenceOptions";
import { PastedTextFields } from "./components/PastedTextFields";
import { SelectedSourceList } from "./components/SelectedSourceList";
import { SourceSearchResults } from "./components/SourceSearchResults";
import { WorkflowUploadOptions } from "./components/WorkflowUploadOptions";
import {
  generationSourceSearchFeedbackSchema,
  type GenerationSourcesSectionProps,
  type SelectedSource,
  type SelectedSourceView,
} from "./GenerationSourcesSection.types";
import { sourceKindLabel, sourcePurposeLabel } from "./source-copy";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The authorized source picker one request page embeds: Library search,
 * exact Library selection, single-use temporary uploads, and bounded pasted
 * text. Selections are browser convenience only — the server revalidates
 * every one at commit and again before provider use. The complete selection
 * travels as one hidden `sources` field on the owning form, so a refresh or
 * failed submit never half-commits a source.
 *
 * The picker renders beside the request form rather than inside it: the
 * Library search is its own `<form>`, and HTML forbids nesting forms, so the
 * server-rendered document would otherwise drop the inner form and reparent
 * its fields into the request. The hidden `sources` input instead names the
 * request form through the standard `form` attribute.
 */
export function GenerationSourcesSection({
  formId,
  library,
  workflowInputs,
  upload,
  defaultPurpose,
}: GenerationSourcesSectionProps) {
  const { revalidate } = useRevalidator();
  const search = useFetcher();
  const [selected, setSelected] = React.useState<SelectedSource[]>([]);
  const [paste, setPaste] = React.useState("");
  const [pastePurpose, setPastePurpose] =
    React.useState<GenerationSourcePurpose>("supporting_material");

  const add = React.useCallback(
    (source: GenerationSourceSelection, name: string) => {
      const parsed = generationSourceSelectionSchema.parse(source);
      setSelected((current) =>
        current.some((one) => isSameAsset(one.source, parsed))
          ? current
          : [...current, { source: parsed, name }],
      );
    },
    [],
  );
  const removeAt = (index: number) =>
    setSelected((current) =>
      current.filter((_, itemIndex) => itemIndex !== index),
    );

  const pastedText = paste.trim();
  const pastedSource: GenerationSourceSelection | undefined =
    pastedText === ""
      ? undefined
      : { kind: "pasted_text", text: pastedText, purpose: pastePurpose };
  const submittedSources: GenerationSourceSelection[] = [
    ...selected.map((one) => one.source),
    ...(pastedSource === undefined ? [] : [pastedSource]),
  ];
  const selectedViews: SelectedSourceView[] = [
    ...selected.map((one, index) => ({
      key: `${one.source.kind}-${assetIdOf(one.source) ?? String(index)}`,
      name: one.name,
      detail: `${sourceKindLabel(one.source.kind)} · ${sourcePurposeLabel(one.source.purpose)}`,
      onRemove: () => removeAt(index),
    })),
    ...(pastedSource === undefined
      ? []
      : [
          {
            key: "pasted_text",
            name: sourceKindLabel("pasted_text"),
            detail: sourcePurposeLabel(pastePurpose),
            onRemove: () => setPaste(""),
          },
        ]),
  ];
  const searchFeedback = generationSourceSearchFeedbackSchema.safeParse(
    search.data,
  );
  const isSearching = search.state !== "idle";

  return (
    <div className="grid gap-6">
      <input
        type="hidden"
        name="sources"
        form={formId}
        value={JSON.stringify(submittedSources)}
      />
      <SelectedSourceList sources={selectedViews} />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-3">
          <h3 className="font-medium">From the approved Library</h3>
          <search.Form method="post" className="flex gap-2">
            <input type="hidden" name="intent" value="search" />
            <input
              className={clsx(inputClass, "min-w-0 flex-1")}
              name="query"
              aria-label="Search the Library"
              placeholder="Search approved references"
              required
            />
            <button
              className="cursor-pointer rounded-md border border-border px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              type="submit"
              disabled={isSearching}
            >
              {isSearching ? "Searching…" : "Search"}
            </button>
          </search.Form>
          <SourceSearchResults
            feedback={searchFeedback.success ? searchFeedback.data : undefined}
            defaultPurpose={defaultPurpose}
            onAdd={(row, purpose) =>
              add(
                {
                  kind: "library_reference",
                  assetId: row.assetId,
                  purpose,
                  selectionMethod: "semantic_search",
                },
                row.name,
              )
            }
          />
          <LibraryReferenceOptions
            rows={library}
            defaultPurpose={defaultPurpose}
            onAdd={(row, purpose) =>
              add(
                {
                  kind: "library_reference",
                  assetId: row.id,
                  purpose,
                  selectionMethod: "exact",
                },
                row.name,
              )
            }
          />
        </div>
        <div className="grid content-start gap-3">
          <h3 className="font-medium">Your own material for this run</h3>
          <WorkflowUploadOptions
            rows={workflowInputs}
            defaultPurpose={defaultPurpose}
            onAdd={(row, purpose) =>
              add(
                { kind: "workflow_input", assetId: row.id, purpose },
                row.name,
              )
            }
          />
          <AssetUploader
            purpose="workflow_input"
            heading="Upload a file for this run"
            description="The file is checked before it can be used, stays out of the Library, and is attached to one run when you generate."
            policy={upload}
            onUploadSettled={() => void revalidate()}
          />
          <PastedTextFields
            text={paste}
            purpose={pastePurpose}
            onTextChange={setPaste}
            onPurposeChange={setPastePurpose}
          />
        </div>
      </div>
    </div>
  );
}

function assetIdOf(source: GenerationSourceSelection): string | undefined {
  return "assetId" in source ? source.assetId : undefined;
}

/** The same exact asset may enter a run once, whichever picker found it. */
function isSameAsset(
  one: GenerationSourceSelection,
  other: GenerationSourceSelection,
): boolean {
  const oneId = assetIdOf(one);
  return (
    oneId !== undefined && one.kind === other.kind && oneId === assetIdOf(other)
  );
}
