import type {
  GenerationOutputMode,
  GenerationPlacement,
} from "~/schemas/generation";

import type { AdBriefContext } from "./ad-deliverables.types";

export const AD_OUTPUT_MODE_LABELS: Readonly<
  Record<GenerationOutputMode, string>
> = {
  copy_only: "Copy only",
  image_only: "Images only",
  image_and_copy: "Images and copy",
};

export function adOutputModeExpectsImages(mode: GenerationOutputMode): boolean {
  return mode !== "copy_only";
}

export function adOutputModeExpectsCopy(mode: GenerationOutputMode): boolean {
  return mode !== "image_only";
}

/** The facts that bind one persisted generated file to one ad item. */
export interface AdItemFile {
  readonly generationOutputId: string;
  readonly itemIndex: number | null;
}

/**
 * The private files one ad item owns: those the durable read model published
 * for this exact output, at this item's array position. Files of another
 * version — a rejected attempt's images stay persisted and unpublished — never
 * appear beside an item they did not belong to.
 */
export function filesForAdItem<File extends AdItemFile>(
  files: readonly File[],
  outputId: string,
  itemIndex: number,
): File[] {
  return files.filter(
    (file) =>
      file.generationOutputId === outputId && file.itemIndex === itemIndex,
  );
}

export function adPlacementNamed(
  brief: AdBriefContext,
  name: string | undefined,
): GenerationPlacement | undefined {
  if (name === undefined) return undefined;
  return brief.placements.find((placement) => placement.name === name);
}
