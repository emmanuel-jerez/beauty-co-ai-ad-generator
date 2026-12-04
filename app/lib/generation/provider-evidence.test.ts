import { describe, expect, it } from "vitest";

import {
  generationBriefContextSchema,
  generationCandidateDirectionSchema,
  generationOutputContentSchema,
  generationVisualNoveltyRepresentationSchema,
} from "~/schemas/generation";

import {
  generationRequestEvidence,
  imageGenerationProviderEvidence,
  outputEvaluationProviderEvidence,
  outputNoveltyEmbeddingValue,
  outputNoveltyJudgeEvidence,
  visualNoveltyProviderEvidence,
  visualNoveltyRepresentationMatchesRasters,
  type GeneratedRasterEvidence,
  type GenerationEvidenceContext,
} from "./provider-evidence";

const sourceBytes = Uint8Array.from([9, 8, 7]);
const context = {
  product: { id: "product-1", name: "Barrier Serum", description: null },
  audience: { id: "audience-1", name: "Adults 40+", description: null },
  funnel: {
    id: "funnel-1",
    name: "Store",
    destination: "Storefront",
    description: null,
  },
  briefContext: generationBriefContextSchema.parse({
    deliverableKind: "tof_ad",
    outputMode: "image_and_copy",
    quantity: 1,
    placements: [{ name: "Feed", pixelWidth: 1080, pixelHeight: 1350 }],
    callToAction: "Shop now",
    requiredBadges: ["Dermatologist reviewed"],
    requiredClaims: ["Supports the skin barrier"],
    prohibitedClaims: ["Cures eczema"],
  }),
  sourceFacts: [{ kind: "library_reference", assetId: "asset-1" }],
  sourceImages: [
    { sourceIndex: 0, contentType: "image/webp", bytes: sourceBytes },
  ],
  brandRules: ["Use the approved wordmark."],
  claimRules: [{ kind: "prohibited", text: "Never promise a cure." }],
} satisfies GenerationEvidenceContext;

const candidateDirection = generationCandidateDirectionSchema.parse({
  summary: "A product-first composition.",
  keyElements: ["package", "badge"],
});

const outputContent = generationOutputContentSchema.parse({
  deliverableKind: "tof_ad",
  items: [
    {
      placementName: "Feed",
      copy: {
        headline: "Barrier support",
        primaryText: "A calm daily routine.",
        callToAction: "Shop now",
      },
      imageDirection: "Package beside the required badge.",
    },
  ],
});

const rasters = {
  generatedFiles: [
    {
      attachmentIndex: 0,
      itemIndex: 0,
      checksumSha256: "ab".repeat(32),
      contentType: "image/png",
      pixelWidth: 1080,
      pixelHeight: 1350,
    },
  ],
  generatedImages: [
    { contentType: "image/png", bytes: Uint8Array.from([1, 2, 3]) },
  ],
} satisfies GeneratedRasterEvidence;

const visualRepresentation = generationVisualNoveltyRepresentationSchema.parse({
  images: [
    {
      attachmentIndex: 0,
      itemIndex: 0,
      summary: "A centered product package.",
      visibleText: ["Dermatologist reviewed"],
      subjects: ["Product package"],
      productDepictions: ["Front-facing package"],
      composition: "Centered package with negative space.",
      colors: ["White", "Blue"],
      styles: ["Studio photograph"],
    },
  ],
});

describe("generation provider evidence", () => {
  it("carries the full committed request into each image call", () => {
    if (outputContent.deliverableKind !== "tof_ad") {
      throw new Error("expected TOF test output");
    }
    if (context.briefContext.deliverableKind !== "tof_ad") {
      throw new Error("expected TOF test brief");
    }
    const evidence = imageGenerationProviderEvidence({
      context,
      priorAttempts: [],
      candidateDirection,
      outputContent,
      itemIndex: 0,
      placement: context.briefContext.placements[0] ?? { name: "missing" },
    });

    expect(evidence.reference).toMatchObject({
      contract: "generation_image_evidence_v1",
      request: {
        product: { name: "Barrier Serum" },
        briefContext: {
          requiredBadges: ["Dermatologist reviewed"],
          prohibitedClaims: ["Cures eczema"],
        },
        sources: [{ assetId: "asset-1" }],
      },
      candidateDirection,
      generatedItem: {
        itemIndex: 0,
        content: {
          copy: { headline: "Barrier support" },
          imageDirection: "Package beside the required badge.",
        },
        requestedPlacement: { name: "Feed" },
      },
      sourceImageAttachments: [{ attachmentIndex: 0, sourceIndex: 0 }],
    });
    expect(evidence.images).toEqual([
      { contentType: "image/webp", bytes: sourceBytes },
    ]);
    expect(generationRequestEvidence(context, []).priorAttempts).toEqual([]);
  });

  it("labels generated and source rasters in one evaluation packet", () => {
    const evidence = outputEvaluationProviderEvidence({
      context,
      priorAttempts: [],
      candidateDirection,
      outputContent,
      rasters,
    });

    expect(evidence.reference).toMatchObject({
      contract: "generation_evaluation_evidence_v1",
      generatedOutput: outputContent,
      brandRules: ["Use the approved wordmark."],
      claimRules: [{ kind: "prohibited" }],
      attachments: {
        generatedImages: [{ attachmentIndex: 0, itemIndex: 0 }],
        sourceImages: [{ attachmentIndex: 1, sourceIndex: 0 }],
      },
    });
    expect(evidence.images.map((image) => [...image.bytes])).toEqual([
      [1, 2, 3],
      [9, 8, 7],
    ]);
  });

  it("binds exact rasters into visual semantic novelty and its judge", () => {
    const visualImage = visualRepresentation.images[0];
    if (visualImage === undefined) throw new Error("expected visual evidence");
    expect(
      visualNoveltyProviderEvidence({ outputContent, rasters }).images,
    ).toEqual(rasters.generatedImages);
    expect(
      visualNoveltyRepresentationMatchesRasters(visualRepresentation, rasters),
    ).toBe(true);
    expect(
      visualNoveltyRepresentationMatchesRasters(
        { images: [{ ...visualImage, itemIndex: 1 }] },
        rasters,
      ),
    ).toBe(false);

    const judge = outputNoveltyJudgeEvidence({
      content: outputContent,
      visualRepresentation,
      rasters,
    });
    expect(judge.current).toMatchObject({
      contract: "generation_output_novelty_evidence_v1",
      visualRepresentation,
    });
    expect(judge.images).toEqual(rasters.generatedImages);
    expect(
      JSON.parse(
        outputNoveltyEmbeddingValue({
          content: outputContent,
          visualRepresentation,
        }),
      ),
    ).toEqual({ content: outputContent, visualRepresentation });
  });
});
