import type {
  GenerationCandidateDirection,
  GenerationOutputContent,
  GenerationPlacement,
  GenerationVisualNoveltyRepresentation,
} from "~/schemas/generation";

import type { ResolvedGenerationContext } from "./context.server";
import {
  snapshotPriorAttemptEvidence,
  type PriorAttemptEvidence,
} from "./retry-evidence";

export interface ProviderImageEvidence {
  readonly contentType: "image/jpeg" | "image/png" | "image/webp";
  readonly bytes: Uint8Array;
}

export interface GeneratedRasterDescriptor {
  readonly attachmentIndex: number;
  readonly itemIndex: number | null;
  readonly checksumSha256: string;
  readonly contentType: ProviderImageEvidence["contentType"];
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

export interface GeneratedRasterEvidence {
  readonly generatedFiles: readonly GeneratedRasterDescriptor[];
  readonly generatedImages: readonly ProviderImageEvidence[];
}

export type GenerationEvidenceContext = Pick<
  ResolvedGenerationContext,
  | "product"
  | "audience"
  | "funnel"
  | "briefContext"
  | "sourceFacts"
  | "sourceImages"
  | "brandRules"
  | "claimRules"
>;

type AdGenerationOutputContent = Extract<
  GenerationOutputContent,
  { readonly deliverableKind: "tof_ad" | "bof_ad" }
>;

interface GenerationRequestProviderEvidence {
  readonly product: GenerationEvidenceContext["product"];
  readonly audience: GenerationEvidenceContext["audience"];
  readonly funnel: GenerationEvidenceContext["funnel"];
  readonly briefContext: GenerationEvidenceContext["briefContext"];
  readonly sources: GenerationEvidenceContext["sourceFacts"];
  readonly priorAttempts: readonly PriorAttemptEvidence[];
}

interface SourceImageAttachment {
  readonly attachmentIndex: number;
  readonly sourceIndex: number;
}

interface ProviderEvidencePacket<Reference> {
  readonly reference: Reference;
  readonly images: readonly ProviderImageEvidence[];
}

/** The finite committed request packet shared by every creative boundary. */
export function generationRequestEvidence(
  context: GenerationEvidenceContext,
  priorAttempts: readonly PriorAttemptEvidence[],
): GenerationRequestProviderEvidence {
  return {
    product: context.product,
    audience: context.audience,
    funnel: context.funnel,
    briefContext: context.briefContext,
    sources: context.sourceFacts,
    priorAttempts: snapshotPriorAttemptEvidence(priorAttempts),
  };
}

export function imageGenerationProviderEvidence(input: {
  readonly context: GenerationEvidenceContext;
  readonly priorAttempts: readonly PriorAttemptEvidence[];
  readonly candidateDirection: GenerationCandidateDirection;
  readonly outputContent: AdGenerationOutputContent;
  readonly itemIndex: number;
  readonly placement: GenerationPlacement;
}): ProviderEvidencePacket<{
  readonly contract: "generation_image_evidence_v1";
  readonly request: GenerationRequestProviderEvidence;
  readonly candidateDirection: GenerationCandidateDirection;
  readonly generatedItem: {
    readonly itemIndex: number;
    readonly content: AdGenerationOutputContent["items"][number];
    readonly requestedPlacement: GenerationPlacement;
  };
  readonly sourceImageAttachments: readonly SourceImageAttachment[];
}> {
  const item = input.outputContent.items[input.itemIndex];
  if (item === undefined) {
    throw new Error("Generated image evidence must reference one ad item.");
  }
  return {
    reference: {
      contract: "generation_image_evidence_v1",
      request: generationRequestEvidence(input.context, input.priorAttempts),
      candidateDirection: input.candidateDirection,
      generatedItem: {
        itemIndex: input.itemIndex,
        content: item,
        requestedPlacement: input.placement,
      },
      sourceImageAttachments: sourceImageAttachments(input.context, 0),
    },
    images: providerSourceImages(input.context),
  } as const;
}

export function outputEvaluationProviderEvidence(input: {
  readonly context: GenerationEvidenceContext;
  readonly priorAttempts: readonly PriorAttemptEvidence[];
  readonly candidateDirection: GenerationCandidateDirection;
  readonly outputContent: GenerationOutputContent;
  readonly rasters: GeneratedRasterEvidence;
}): ProviderEvidencePacket<{
  readonly contract: "generation_evaluation_evidence_v1";
  readonly request: GenerationRequestProviderEvidence;
  readonly candidateDirection: GenerationCandidateDirection;
  readonly generatedOutput: GenerationOutputContent;
  readonly brandRules: GenerationEvidenceContext["brandRules"];
  readonly claimRules: GenerationEvidenceContext["claimRules"];
  readonly attachments: {
    readonly generatedImages: readonly GeneratedRasterDescriptor[];
    readonly sourceImages: readonly SourceImageAttachment[];
  };
}> {
  return {
    reference: {
      contract: "generation_evaluation_evidence_v1",
      request: generationRequestEvidence(input.context, input.priorAttempts),
      candidateDirection: input.candidateDirection,
      generatedOutput: input.outputContent,
      brandRules: input.context.brandRules,
      claimRules: input.context.claimRules,
      attachments: {
        generatedImages: input.rasters.generatedFiles,
        sourceImages: sourceImageAttachments(
          input.context,
          input.rasters.generatedImages.length,
        ),
      },
    },
    images: [
      ...input.rasters.generatedImages,
      ...providerSourceImages(input.context),
    ],
  } as const;
}

export function visualNoveltyProviderEvidence(input: {
  readonly outputContent: GenerationOutputContent;
  readonly rasters: GeneratedRasterEvidence;
}): ProviderEvidencePacket<{
  readonly contract: "generation_visual_novelty_evidence_v1";
  readonly generatedOutput: GenerationOutputContent;
  readonly generatedImages: readonly GeneratedRasterDescriptor[];
}> {
  return {
    reference: {
      contract: "generation_visual_novelty_evidence_v1",
      generatedOutput: input.outputContent,
      generatedImages: input.rasters.generatedFiles,
    },
    images: input.rasters.generatedImages,
  } as const;
}

export function visualNoveltyRepresentationMatchesRasters(
  representation: GenerationVisualNoveltyRepresentation,
  rasters: GeneratedRasterEvidence,
): boolean {
  return (
    representation.images.length === rasters.generatedFiles.length &&
    representation.images.every((image, index) => {
      const file = rasters.generatedFiles[index];
      return (
        file !== undefined &&
        image.attachmentIndex === file.attachmentIndex &&
        image.itemIndex === file.itemIndex
      );
    })
  );
}

export function outputNoveltyEmbeddingValue(input: {
  readonly content: GenerationOutputContent;
  readonly visualRepresentation: GenerationVisualNoveltyRepresentation | null;
}): string {
  return JSON.stringify({
    content: input.content,
    visualRepresentation: input.visualRepresentation,
  });
}

export function outputNoveltyJudgeEvidence(input: {
  readonly content: GenerationOutputContent;
  readonly visualRepresentation: GenerationVisualNoveltyRepresentation | null;
  readonly rasters: GeneratedRasterEvidence;
}): {
  readonly current: {
    readonly contract: "generation_output_novelty_evidence_v1";
    readonly generatedOutput: GenerationOutputContent;
    readonly generatedImages: readonly GeneratedRasterDescriptor[];
    readonly visualRepresentation: GenerationVisualNoveltyRepresentation | null;
  };
  readonly images: readonly ProviderImageEvidence[];
} {
  return {
    current: {
      contract: "generation_output_novelty_evidence_v1",
      generatedOutput: input.content,
      generatedImages: input.rasters.generatedFiles,
      visualRepresentation: input.visualRepresentation,
    },
    images: input.rasters.generatedImages,
  } as const;
}

function providerSourceImages(
  context: GenerationEvidenceContext,
): readonly ProviderImageEvidence[] {
  return context.sourceImages.map((image) => ({
    contentType: image.contentType,
    bytes: image.bytes,
  }));
}

function sourceImageAttachments(
  context: GenerationEvidenceContext,
  attachmentOffset: number,
): readonly SourceImageAttachment[] {
  return context.sourceImages.map((image, sourceImageIndex) => ({
    attachmentIndex: attachmentOffset + sourceImageIndex,
    sourceIndex: image.sourceIndex,
  }));
}
