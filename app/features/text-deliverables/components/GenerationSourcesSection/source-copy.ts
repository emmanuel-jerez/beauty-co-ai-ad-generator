import { PROCESSING_STATUS_LABELS } from "~/components/AssetIngestionList/asset-status-copy";
import { assetProcessingStatusSchema } from "~/schemas/asset";
import type {
  GenerationSourceKind,
  GenerationSourcePurpose,
} from "~/schemas/generation";

/**
 * Why a source is attached, in the words a creator reads. The submitted
 * values stay the shared schema's; only the option text changes. Exhaustive
 * by construction: a purpose added to the schema is a type error here rather
 * than a raw value in a menu.
 */
export const GENERATION_SOURCE_PURPOSE_LABELS = {
  benchmark_reference: "Benchmark reference",
  product_visual: "Product visual",
  brand_asset: "Brand asset",
  supporting_material: "Supporting material",
} as const satisfies Record<GenerationSourcePurpose, string>;

/** Where a source came from, as the selected list names it. */
export const GENERATION_SOURCE_KIND_LABELS = {
  library_reference: "Library reference",
  workflow_input: "Temporary upload",
  pasted_text: "Pasted text",
} as const satisfies Record<GenerationSourceKind, string>;

export function sourcePurposeLabel(purpose: GenerationSourcePurpose): string {
  return GENERATION_SOURCE_PURPOSE_LABELS[purpose];
}

export function sourceKindLabel(kind: GenerationSourceKind): string {
  return GENERATION_SOURCE_KIND_LABELS[kind];
}

/**
 * A temporary upload's processing state as the Library spells it. The
 * workspace read returns the column as text, so an unrecognized value is
 * shown as itself rather than guessed at.
 */
export function uploadStatusLabel(processingStatus: string): string {
  const parsed = assetProcessingStatusSchema.safeParse(processingStatus);
  return parsed.success
    ? PROCESSING_STATUS_LABELS[parsed.data]
    : processingStatus;
}

/** "91% match" for a search hit, or nothing when the search gave no score. */
export function searchMatchLabel(
  score: number | null | undefined,
): string | undefined {
  if (score === null || score === undefined) return undefined;
  return `${String(Math.round(score * 100))}% match`;
}
