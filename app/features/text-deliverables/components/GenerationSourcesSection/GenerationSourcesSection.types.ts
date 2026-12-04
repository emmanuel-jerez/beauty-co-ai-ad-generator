import { z } from "zod";

import type { AssetUploadPolicy } from "~/components/AssetUploader/AssetUploader.types";
import type {
  GenerationSourcePurpose,
  GenerationSourceSelection,
} from "~/schemas/generation";

export interface GenerationSourceLibraryRow {
  readonly id: string;
  readonly name: string;
}

export interface GenerationSourceUploadRow {
  readonly id: string;
  readonly name: string;
  readonly processingStatus: string;
}

export interface GenerationSourcesSectionProps {
  /**
   * The `id` of the sibling request form that submits the hidden `sources`
   * field. The section must not be rendered inside that form.
   */
  readonly formId: string;
  readonly library: readonly GenerationSourceLibraryRow[];
  readonly workflowInputs: readonly GenerationSourceUploadRow[];
  readonly upload: AssetUploadPolicy;
  /** The purpose a deliverable's sources most often carry, preselected per row. */
  readonly defaultPurpose: GenerationSourcePurpose;
}

/** One picked asset with the name a person recognizes it by. */
export interface SelectedSource {
  readonly source: GenerationSourceSelection;
  readonly name: string;
}

/** One line of the "selected for this run" list, whatever kind of source it is. */
export interface SelectedSourceView {
  readonly key: string;
  readonly name: string;
  /** Kind and purpose in human words, e.g. "Library reference · Benchmark reference". */
  readonly detail: string;
  readonly onRemove: () => void;
}

/**
 * What the owning route's `intent=search` action returns, revalidated at this
 * client boundary: fetcher data crosses the wire as unknown, and the shared
 * schemas own the server-side truth.
 */
export const generationSourceSearchFeedbackSchema = z.union([
  z.object({
    success: z.literal(true),
    intent: z.literal("search"),
    results: z.array(
      z.object({
        assetId: z.string(),
        name: z.string(),
        score: z.number().nullish(),
      }),
    ),
  }),
  z.object({
    success: z.literal(false),
    intent: z.string(),
    error: z.string(),
  }),
]);

export type GenerationSourceSearchFeedback = z.infer<
  typeof generationSourceSearchFeedbackSchema
>;

export type GenerationSourceSearchResult = Extract<
  GenerationSourceSearchFeedback,
  { readonly success: true }
>["results"][number];
