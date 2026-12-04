import { z } from "zod";

import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "./generation-config";
import { clerkContinuationIdentitySchema } from "./clerk-identity";
import { outboxEventTypeSchema, type OutboxEventType } from "./outbox";
import { sha256ChecksumSchema } from "./asset";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe Phase 3's generation domain (product brief
// §6.4, §7, §11–§13, §20): the structured standalone campaign context each of
// the four deliverables is requested with, the durable workflow that produces
// it, the bounded attempts inside that workflow, the immutable output
// versions and private generated files it persists, and the exact sources it
// was allowed to read. MR-05 and MR-06 consume these contracts and may not
// revise them concurrently; a required change stops both parallel tracks for
// a serial contract correction (plan rule 5).
//
// Every enum below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`; SQL cannot import an array, so the test suites
// assert the two never drift.

export const generationWorkflowIdSchema = z
  .uuid()
  .brand<"GenerationWorkflowId">();
export type GenerationWorkflowId = z.infer<typeof generationWorkflowIdSchema>;

export const generationAttemptIdSchema = z
  .uuid()
  .brand<"GenerationAttemptId">();
export type GenerationAttemptId = z.infer<typeof generationAttemptIdSchema>;

export const generationOutputIdSchema = z.uuid().brand<"GenerationOutputId">();
export type GenerationOutputId = z.infer<typeof generationOutputIdSchema>;

export const generationOutputFileIdSchema = z
  .uuid()
  .brand<"GenerationOutputFileId">();
export type GenerationOutputFileId = z.infer<
  typeof generationOutputFileIdSchema
>;

export const generationSourceIdSchema = z.uuid().brand<"GenerationSourceId">();
export type GenerationSourceId = z.infer<typeof generationSourceIdSchema>;

export const generationProviderOperationIdSchema = z
  .uuid()
  .brand<"GenerationProviderOperationId">();
export type GenerationProviderOperationId = z.infer<
  typeof generationProviderOperationIdSchema
>;

/**
 * The four standalone deliverables Phase 3 generates (product brief §7, §25).
 * Full Journey is deliberately absent: parent/child orchestration is Phase 5,
 * and adding it later is a constraint change, not a redesign.
 */
export const generationDeliverableKindSchema = z.enum([
  "advertorial",
  "creator_brief",
  "tof_ad",
  "bof_ad",
]);

export type GenerationDeliverableKind = z.infer<
  typeof generationDeliverableKindSchema
>;

export const GENERATION_DELIVERABLE_KINDS: readonly GenerationDeliverableKind[] =
  generationDeliverableKindSchema.options;

/**
 * What a TOF/BOF request wants produced (product brief §7.2): copy, images,
 * or both. Text-first deliverables have no mode — an advertorial is copy by
 * definition.
 */
export const generationOutputModeSchema = z.enum([
  "copy_only",
  "image_only",
  "image_and_copy",
]);

export type GenerationOutputMode = z.infer<typeof generationOutputModeSchema>;

export const GENERATION_OUTPUT_MODES: readonly GenerationOutputMode[] =
  generationOutputModeSchema.options;

/**
 * Where one bounded candidate attempt stands inside a workflow (product brief
 * §11 steps 7–9):
 *
 * - `proposed` — a candidate direction exists; nothing external has run.
 * - `reserved` — the direction's concept passed the novelty check and holds
 *   an atomic active-cycle reservation.
 * - `generating` — the provider call is in flight (its identity was persisted
 *   first — see `generation_provider_operations`).
 * - `evaluating` — output exists; quality, brand, claims, and output-stage
 *   novelty are being judged.
 * - `accepted` — the attempt produced the workflow's accepted output. Terminal.
 * - `rejected` — the pipeline declined it (novelty, quality, brand, claims).
 *   Terminal, and deliberately preserved: a rejected attempt is the avoidance
 *   context later attempts receive (§12).
 * - `failed` — a provider or system failure ended it, with a recorded safe
 *   classification. Terminal, reachable from every non-terminal state.
 */
export const generationAttemptStatusSchema = z.enum([
  "proposed",
  "reserved",
  "generating",
  "evaluating",
  "accepted",
  "rejected",
  "failed",
]);

export type GenerationAttemptStatus = z.infer<
  typeof generationAttemptStatusSchema
>;

export const GENERATION_ATTEMPT_STATUSES: readonly GenerationAttemptStatus[] =
  generationAttemptStatusSchema.options;

/** The three states no attempt ever leaves. */
export const TERMINAL_GENERATION_ATTEMPT_STATUSES: readonly GenerationAttemptStatus[] =
  ["accepted", "rejected", "failed"];

/**
 * The legal moves. Forward-only — `accepted` is reachable only through
 * `evaluating`, so no output can look accepted without having been judged.
 * `failed` is reachable from every non-terminal state, while `rejected` is a
 * judgment and happens only where one is made: before reserving (not novel),
 * after reserving (declined pre-spend), or after evaluating — never in the
 * middle of a provider call.
 *
 * Postgres cannot compare a row's previous value in a CHECK without a
 * trigger, and triggers need hand-written migrations this repository does not
 * allow (rules/db.md). So this map is the transition authority: state-changing
 * writes guard on the expected current status, and the unit suite holds the
 * map to the shape described above.
 */
export const GENERATION_ATTEMPT_TRANSITIONS: Readonly<
  Record<GenerationAttemptStatus, readonly GenerationAttemptStatus[]>
> = {
  proposed: ["reserved", "rejected", "failed"],
  reserved: ["generating", "rejected", "failed"],
  generating: ["evaluating", "failed"],
  evaluating: ["accepted", "rejected", "failed"],
  accepted: [],
  rejected: [],
  failed: [],
};

export function canTransitionGenerationAttemptStatus(
  from: GenerationAttemptStatus,
  to: GenerationAttemptStatus,
): boolean {
  return GENERATION_ATTEMPT_TRANSITIONS[from].includes(to);
}

/**
 * Where one selected source came from (product brief §21): the governed
 * Library, a temporary upload that passed the same untrusted processing
 * boundary, or bounded pasted text. Never a URL — §16 forbids the system
 * claiming to visit one.
 */
export const generationSourceKindSchema = z.enum([
  "library_reference",
  "workflow_input",
  "pasted_text",
]);

export type GenerationSourceKind = z.infer<typeof generationSourceKindSchema>;

export const GENERATION_SOURCE_KINDS: readonly GenerationSourceKind[] =
  generationSourceKindSchema.options;

/**
 * Why the source was attached (product brief §7) — the same word the asset
 * domain uses for "what this thing is for": a benchmark to emulate, product
 * photography or an approved visual to feature, a brand asset to respect, or
 * supporting material such as survey data.
 */
export const generationSourcePurposeSchema = z.enum([
  "benchmark_reference",
  "product_visual",
  "brand_asset",
  "supporting_material",
]);

export type GenerationSourcePurpose = z.infer<
  typeof generationSourcePurposeSchema
>;

export const GENERATION_SOURCE_PURPOSES: readonly GenerationSourcePurpose[] =
  generationSourcePurposeSchema.options;

/**
 * How a Library reference was found (plan decision D-P3-4): picked exactly,
 * or discovered through authorized File Search. Provider hints are evidence
 * for this provenance fact, never authorization — every source is
 * reauthorized against current database truth before generation reads it.
 */
export const generationSourceSelectionMethodSchema = z.enum([
  "exact",
  "semantic_search",
]);

export type GenerationSourceSelectionMethod = z.infer<
  typeof generationSourceSelectionMethodSchema
>;

export const GENERATION_SOURCE_SELECTION_METHODS: readonly GenerationSourceSelectionMethod[] =
  generationSourceSelectionMethodSchema.options;

/**
 * How much pasted reference text one source may carry. Pasted text is request
 * data and untrusted reference content (plan initiative invariants), so the
 * ceiling is explicit rather than "whatever the form submitted".
 */
export const GENERATION_PASTED_TEXT_MAX_LENGTH = 20_000;

export const generationPastedTextSchema = z
  .string()
  .trim()
  .min(1, { error: "must be non-empty pasted reference text" })
  .max(GENERATION_PASTED_TEXT_MAX_LENGTH, {
    error: `must be at most ${GENERATION_PASTED_TEXT_MAX_LENGTH} characters`,
  });

const shortText = z.string().trim().min(1).max(500);
const directionText = z.string().trim().min(1).max(2_000);
const longText = z.string().trim().min(1).max(20_000);

/**
 * One output placement (product brief §7.2): a named surface plus whichever
 * of exact pixel dimensions or an aspect ratio the placement is specified by.
 */
interface PlacementDimensionConstraint {
  readonly pixelWidth?: number | undefined;
  readonly pixelHeight?: number | undefined;
  readonly aspectRatio?: string | undefined;
}

export const generationPlacementSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    pixelWidth: z.int().positive().max(10_000).optional(),
    pixelHeight: z.int().positive().max(10_000).optional(),
    aspectRatio: z
      .string()
      .regex(/^\d{1,3}:\d{1,3}$/u, {
        error: "must be an aspect ratio such as 4:5",
      })
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      (value.pixelWidth === undefined) === (value.pixelHeight === undefined),
    {
      error: "must supply pixel dimensions as a pair or not at all",
      path: ["pixelHeight"],
    },
  )
  .refine(
    (value) =>
      value.pixelWidth === undefined ||
      value.pixelHeight === undefined ||
      value.aspectRatio === undefined ||
      generationPlacementMatchesDimensions(value, {
        pixelWidth: value.pixelWidth,
        pixelHeight: value.pixelHeight,
      }),
    {
      error: "aspect ratio must match the supplied pixel dimensions",
      path: ["aspectRatio"],
    },
  );

export type GenerationPlacement = z.infer<typeof generationPlacementSchema>;

export function generationPlacementMatchesDimensions(
  placement: PlacementDimensionConstraint,
  dimensions: {
    readonly pixelWidth: number;
    readonly pixelHeight: number;
  },
): boolean {
  if (
    placement.pixelWidth !== undefined &&
    placement.pixelHeight !== undefined &&
    (placement.pixelWidth !== dimensions.pixelWidth ||
      placement.pixelHeight !== dimensions.pixelHeight)
  ) {
    return false;
  }
  if (placement.aspectRatio === undefined) return true;
  const [ratioWidthText, ratioHeightText, ...unexpected] =
    placement.aspectRatio.split(":");
  if (
    ratioWidthText === undefined ||
    ratioHeightText === undefined ||
    unexpected.length > 0
  ) {
    return false;
  }
  const ratioWidth = Number(ratioWidthText);
  const ratioHeight = Number(ratioHeightText);
  if (
    !Number.isInteger(ratioWidth) ||
    !Number.isInteger(ratioHeight) ||
    ratioWidth <= 0 ||
    ratioHeight <= 0
  ) {
    return false;
  }
  return (
    dimensions.pixelWidth * ratioHeight === dimensions.pixelHeight * ratioWidth
  );
}

/**
 * Quantity ceiling for one TOF/BOF request until §27.9 resolves the real
 * policy numbers. This is the capability ceiling — the active generation
 * policy narrows it, and 40-item orchestration maturity remains Phase 5.
 */
export const GENERATION_MAX_ITEMS_PER_REQUEST = 40;

const advertorialBriefContextSchema = z
  .object({
    deliverableKind: z.literal("advertorial"),
    angle: shortText,
    offer: shortText.optional(),
    structure: shortText.optional(),
    targetWordCount: z.int().min(50).max(10_000).optional(),
    supportingClaims: z.array(shortText).max(50),
    restrictions: z.array(shortText).max(50),
  })
  .strict();

const creatorBriefBriefContextSchema = z
  .object({
    deliverableKind: z.literal("creator_brief"),
    angle: shortText,
    platform: z.string().trim().min(1).max(100),
    targetDurationSeconds: z.int().min(5).max(3_600),
    deliverableFormat: z.string().trim().min(1).max(200),
    /**
     * Structured workflow metadata, not prompt prose (product brief §7.3) —
     * mirrored into its own column so a later reminder sweep can read it
     * without parsing this context.
     */
    deadlineAt: z.iso.datetime(),
    talkingPoints: z.array(directionText).min(1).max(40),
    requiredShots: z.array(directionText).max(40),
    requiredClaims: z.array(shortText).max(50),
    prohibitedClaims: z.array(shortText).max(50),
    callToAction: shortText,
  })
  .strict();

const adBriefContextShape = {
  outputMode: generationOutputModeSchema,
  quantity: z.int().min(1).max(GENERATION_MAX_ITEMS_PER_REQUEST),
  placements: z
    .array(generationPlacementSchema)
    .min(1)
    .max(20)
    .superRefine((placements, context) => {
      const names = new Set<string>();
      placements.forEach((placement, index) => {
        if (names.has(placement.name)) {
          context.addIssue({
            code: "custom",
            message: "placement names must be unique",
            path: [index, "name"],
          });
        }
        names.add(placement.name);
      });
    }),
  styleDirection: directionText.optional(),
  layoutDirection: directionText.optional(),
  offer: shortText.optional(),
  callToAction: shortText,
  requiredBadges: z.array(shortText).max(20),
  requiredClaims: z.array(shortText).max(50),
  prohibitedClaims: z.array(shortText).max(50),
  textOverlayRequirements: directionText.optional(),
} as const;

const tofBriefContextSchema = z
  .object({ deliverableKind: z.literal("tof_ad"), ...adBriefContextShape })
  .strict();

const bofBriefContextSchema = z
  .object({ deliverableKind: z.literal("bof_ad"), ...adBriefContextShape })
  .strict();

/**
 * The structured standalone campaign context one workflow is requested with
 * (product brief §6.3, §7, §21) — everything deliverable-specific the form
 * establishes durably. Product, audience, and funnel are governed-record
 * references and live beside this as real columns; selected sources live in
 * `generation_sources`. The discriminant is repeated in the persisted row's
 * `deliverable_kind` column and a CHECK holds the two equal.
 */
export const generationBriefContextSchema = z.discriminatedUnion(
  "deliverableKind",
  [
    advertorialBriefContextSchema,
    creatorBriefBriefContextSchema,
    tofBriefContextSchema,
    bofBriefContextSchema,
  ],
);

export type GenerationBriefContext = z.infer<
  typeof generationBriefContextSchema
>;

const librarySourceSelectionSchema = z
  .object({
    kind: z.literal("library_reference"),
    assetId: z.uuid(),
    purpose: generationSourcePurposeSchema,
    selectionMethod: generationSourceSelectionMethodSchema,
  })
  .strict();

const workflowInputSourceSelectionSchema = z
  .object({
    kind: z.literal("workflow_input"),
    assetId: z.uuid(),
    purpose: generationSourcePurposeSchema,
  })
  .strict();

const pastedTextSourceSelectionSchema = z
  .object({
    kind: z.literal("pasted_text"),
    text: generationPastedTextSchema,
    purpose: generationSourcePurposeSchema,
  })
  .strict();

/**
 * One browser-supplied source selection. Identity and eligibility are never
 * part of it: the server revalidates every selection against current database
 * truth at commit and again immediately before provider use (invariant 6,
 * plan initiative invariants).
 */
export const generationSourceSelectionSchema = z.discriminatedUnion("kind", [
  librarySourceSelectionSchema,
  workflowInputSourceSelectionSchema,
  pastedTextSourceSelectionSchema,
]);

export type GenerationSourceSelection = z.infer<
  typeof generationSourceSelectionSchema
>;

/** How many sources one request may carry, across all kinds and roles. */
export const GENERATION_MAX_SOURCES = 20;

/**
 * The complete browser-supplied generation request (product brief §11 step
 * 3): governed-record references, the deliverable's structured context, and
 * the source selections. The server validates this, reauthorizes everything
 * it names, and commits the request with its outbox event in one transaction
 * before any external work starts (invariant 9).
 */
export const generationRequestSubmissionSchema = z
  .object({
    productId: productIdSchema,
    audienceId: audienceIdSchema,
    funnelId: funnelIdSchema,
    briefContext: generationBriefContextSchema,
    sources: z
      .array(generationSourceSelectionSchema)
      .max(GENERATION_MAX_SOURCES),
  })
  .strict();

export type GenerationRequestSubmission = z.infer<
  typeof generationRequestSubmissionSchema
>;

/**
 * The proposed creative direction one attempt fingerprints, reserves, and
 * generates from (product brief §11 step 7, §15.6's structured creative
 * attributes). Preserved verbatim on the attempt so later attempts receive it
 * as avoidance context.
 */
export const generationCandidateDirectionSchema = z
  .object({
    summary: z.string().trim().min(1).max(1_000),
    angle: shortText.optional(),
    hook: shortText.optional(),
    keyElements: z.array(shortText).max(20),
  })
  .strict();

export type GenerationCandidateDirection = z.infer<
  typeof generationCandidateDirectionSchema
>;

/**
 * The quality/brand/claims judgment one attempt's output received (product
 * brief §11 step 9). Novelty has its own decision row; this records the rest
 * of the gate. Findings are authored-safe summaries, never provider text
 * dumps.
 */
export const generationEvaluationSchema = z
  .object({
    qualityScore: z.number().min(0).max(1),
    qualityFloorPassed: z.boolean(),
    brandSafetyPassed: z.boolean(),
    brandSafetyFindings: z.array(shortText).max(50),
    claimsCompliancePassed: z.boolean(),
    claimsFindings: z.array(shortText).max(50),
  })
  .strict();

export type GenerationEvaluation = z.infer<typeof generationEvaluationSchema>;

/**
 * A bounded, model-observed description of the exact generated rasters used
 * for output-stage semantic novelty. These observations are evidence only;
 * they never establish product truth, claim approval, or authorization.
 */
const generationVisualNoveltyImageSchema = z
  .object({
    attachmentIndex: z.int().nonnegative(),
    itemIndex: z.int().nonnegative().nullable(),
    summary: directionText,
    visibleText: z.array(shortText).max(50),
    subjects: z.array(shortText).max(30),
    productDepictions: z.array(shortText).max(20),
    composition: directionText,
    colors: z.array(shortText).max(20),
    styles: z.array(shortText).max(20),
  })
  .strict();

export const generationVisualNoveltyRepresentationSchema = z
  .object({
    images: z
      .array(generationVisualNoveltyImageSchema)
      .max(GENERATION_MAX_ITEMS_PER_REQUEST),
  })
  .strict();

export type GenerationVisualNoveltyRepresentation = z.infer<
  typeof generationVisualNoveltyRepresentationSchema
>;

/**
 * Token and image usage for one provider call, and in aggregate for one
 * output (product brief §12): the provenance §4.5 requires beside every
 * generation.
 */
export const generationUsageSchema = z
  .object({
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
    totalTokens: z.int().nonnegative(),
    imageCount: z.int().nonnegative().optional(),
  })
  .strict();

export type GenerationUsage = z.infer<typeof generationUsageSchema>;

/**
 * What kind of provider work one persisted operation identity covers. The
 * operation row is written before the call (plan initiative invariants), so
 * replay and retry re-find it instead of paying twice.
 */
export const generationProviderOperationKindSchema = z.enum([
  "text_generation",
  "image_generation",
  "embedding",
  "judge",
]);

export type GenerationProviderOperationKind = z.infer<
  typeof generationProviderOperationKindSchema
>;

export const GENERATION_PROVIDER_OPERATION_KINDS: readonly GenerationProviderOperationKind[] =
  generationProviderOperationKindSchema.options;

/**
 * Where one persisted provider operation stands. `pending` exists before the
 * network call begins; the terminal pair mirrors the Phase 2 projection
 * operations ledger this table is modeled on.
 */
export const generationProviderOperationStatusSchema = z.enum([
  "pending",
  "succeeded",
  "failed",
]);

export type GenerationProviderOperationStatus = z.infer<
  typeof generationProviderOperationStatusSchema
>;

export const GENERATION_PROVIDER_OPERATION_STATUSES: readonly GenerationProviderOperationStatus[] =
  generationProviderOperationStatusSchema.options;

const advertorialOutputContentSchema = z
  .object({
    deliverableKind: z.literal("advertorial"),
    headline: shortText,
    sections: z
      .array(
        z
          .object({
            heading: z.string().trim().min(1).max(300).optional(),
            body: longText,
          })
          .strict(),
      )
      .min(1)
      .max(40),
    callToAction: shortText.optional(),
  })
  .strict();

const creatorBriefOutputContentSchema = z
  .object({
    deliverableKind: z.literal("creator_brief"),
    overview: z.string().trim().min(1).max(5_000),
    talkingPoints: z.array(directionText).min(1).max(40),
    shotList: z
      .array(
        z
          .object({
            description: directionText,
            notes: directionText.optional(),
          })
          .strict(),
      )
      .max(40),
    script: longText.optional(),
    callToAction: shortText,
    claimsToInclude: z.array(shortText).max(50),
    claimsToAvoid: z.array(shortText).max(50),
  })
  .strict();

const adCopySchema = z
  .object({
    headline: shortText,
    primaryText: z.string().trim().min(1).max(5_000),
    description: z.string().trim().min(1).max(1_000).optional(),
    callToAction: shortText,
    overlayText: z.string().trim().min(1).max(1_000).optional(),
  })
  .strict();

const adItemSchema = z
  .object({
    placementName: z.string().trim().min(1).max(200).optional(),
    copy: adCopySchema.optional(),
    imageDirection: directionText.optional(),
  })
  .strict()
  .refine(
    (value) => value.copy !== undefined || value.imageDirection !== undefined,
    {
      error: "must carry ad copy, an image direction, or both",
    },
  );

const adOutputContentShape = {
  items: z.array(adItemSchema).min(1).max(GENERATION_MAX_ITEMS_PER_REQUEST),
} as const;

const tofOutputContentSchema = z
  .object({ deliverableKind: z.literal("tof_ad"), ...adOutputContentShape })
  .strict();

const bofOutputContentSchema = z
  .object({ deliverableKind: z.literal("bof_ad"), ...adOutputContentShape })
  .strict();

/**
 * The structured text content of one immutable output version (product brief
 * §11 step 11) — real reviewable creative, not a description of hypothetical
 * creative. Generated image bytes are never in here: they live at private
 * server-generated pathnames recorded in `generation_output_files`, where an
 * ad item's binaries point back to their item by array index. The
 * discriminant is repeated in the persisted row's `deliverable_kind` column
 * and a CHECK holds the two equal.
 */
export const generationOutputContentSchema = z.discriminatedUnion(
  "deliverableKind",
  [
    advertorialOutputContentSchema,
    creatorBriefOutputContentSchema,
    tofOutputContentSchema,
    bofOutputContentSchema,
  ],
);

export type GenerationOutputContent = z.infer<
  typeof generationOutputContentSchema
>;

/**
 * Narrow the provider contract to the exact committed request. In particular,
 * an ad response cannot widen a quantity-one request into forty billable image
 * operations or silently omit one half of an image-and-copy request.
 */
export function generationOutputContentSchemaForBrief(
  brief: GenerationBriefContext,
): z.ZodType<GenerationOutputContent> {
  switch (brief.deliverableKind) {
    case "advertorial":
      return advertorialOutputContentSchema;
    case "creator_brief":
      return creatorBriefOutputContentSchema;
    case "tof_ad":
      return adOutputSchemaForBrief("tof_ad", brief);
    case "bof_ad":
      return adOutputSchemaForBrief("bof_ad", brief);
  }
}

function adOutputSchemaForBrief(
  deliverableKind: "tof_ad" | "bof_ad",
  brief: Extract<
    GenerationBriefContext,
    { readonly deliverableKind: "tof_ad" | "bof_ad" }
  >,
): z.ZodType<GenerationOutputContent> {
  const [firstPlacement, ...remainingPlacements] = brief.placements;
  if (firstPlacement === undefined) {
    throw new Error("Generation ad brief must contain a placement.");
  }
  const shared = {
    placementName: z.enum([
      firstPlacement.name,
      ...remainingPlacements.map((placement) => placement.name),
    ]),
  };
  const item =
    brief.outputMode === "copy_only"
      ? z.object({ ...shared, copy: adCopySchema }).strict()
      : brief.outputMode === "image_only"
        ? z.object({ ...shared, imageDirection: directionText }).strict()
        : z
            .object({
              ...shared,
              copy: adCopySchema,
              imageDirection: directionText,
            })
            .strict();
  const schema: z.ZodType<GenerationOutputContent> = z
    .object({
      deliverableKind: z.literal(deliverableKind),
      items: z.array(item).length(brief.quantity),
    })
    .strict();
  return schema;
}

/**
 * The kinds of binary a generation persists. One value today: TOF/BOF images.
 * Phase 4's export bundles join this list when the exporter that writes them
 * exists — a constraint change, not a redesign.
 */
export const generationOutputFileKindSchema = z.enum(["image"]);

export type GenerationOutputFileKind = z.infer<
  typeof generationOutputFileKindSchema
>;

export const GENERATION_OUTPUT_FILE_KINDS: readonly GenerationOutputFileKind[] =
  generationOutputFileKindSchema.options;

/**
 * What a generated binary may be encoded as: the same safe raster set the UI
 * may render (invariant 8). Provider transport formats are re-encoded or
 * validated into this set before persistence.
 */
export const generationOutputFileContentTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export type GenerationOutputFileContentType = z.infer<
  typeof generationOutputFileContentTypeSchema
>;

export const GENERATION_OUTPUT_FILE_CONTENT_TYPES: readonly GenerationOutputFileContentType[] =
  generationOutputFileContentTypeSchema.options;

/**
 * A server-generated private pathname for one generated binary, pinned to
 * §14's `generated/{workflowId}/` prefix: workflow, then output, then file
 * identity, with a safe raster extension. The database CHECK re-derives this
 * shape from the row's own identifiers, so a file cannot point into another
 * workflow's prefix.
 */
export const generatedOutputPathnameSchema = z
  .string()
  .regex(
    /^generated\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpg|png|webp)$/u,
    {
      error:
        "must be generated/{workflowId}/{outputId}/{fileId}.{jpg|png|webp}",
    },
  )
  .brand<"GeneratedOutputPathname">();

export type GeneratedOutputPathname = z.infer<
  typeof generatedOutputPathnameSchema
>;

/** Replay material retained after a provider effect has fully reconciled. */
export const generationProviderOperationResultSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("structured"), value: z.unknown() }).strict(),
    z
      .object({
        kind: z.literal("embedding"),
        embedding: z.array(z.number().finite()).min(1),
      })
      .strict(),
    z
      .object({
        kind: z.literal("image"),
        fileId: generationOutputFileIdSchema,
        pathname: generatedOutputPathnameSchema,
        contentType: z.literal("image/png"),
        pixelWidth: z.int().positive(),
        pixelHeight: z.int().positive(),
        sizeInBytes: z.int().positive(),
        checksumSha256: sha256ChecksumSchema,
        itemIndex: z.int().nonnegative(),
      })
      .strict(),
  ],
);

export type GenerationProviderOperationResult = z.infer<
  typeof generationProviderOperationResultSchema
>;

/**
 * The outbox event a committed generation request enqueues in the same
 * transaction (invariant 9): the durable instruction to launch the workflow.
 * Emitted by MR-04's request action; consumed by MR-04's launch dispatcher
 * and its isolated scheduled recovery workload (plan decision D-P3-8). A
 * deployment claims this type only when that consumer is registered.
 */
export const GENERATION_RUN_REQUESTED_EVENT_TYPE: OutboxEventType =
  outboxEventTypeSchema.parse("generation.run.requested");

/** The durable instruction that reconciles an accepted cancellation request. */
export const GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE: OutboxEventType =
  outboxEventTypeSchema.parse("generation.cancellation.requested");

/**
 * What the event carries: the workflow reference plus the non-secret Clerk
 * identifiers needed to reauthorize its durable continuation. The workflow
 * row owns every generation fact; the continuation identity is different —
 * it belongs to the verified request session, contains no token or scope
 * snapshot, and cannot be reconstructed from the Neon user foreign key.
 */
export const generationRunRequestedPayloadSchema = z
  .object({
    workflowId: generationWorkflowIdSchema,
    continuation: clerkContinuationIdentitySchema,
  })
  .strict();

export type GenerationRunRequestedPayload = z.infer<
  typeof generationRunRequestedPayloadSchema
>;

export const generationCancellationRequestedPayloadSchema = z
  .object({ workflowId: generationWorkflowIdSchema })
  .strict();

export type GenerationCancellationRequestedPayload = z.infer<
  typeof generationCancellationRequestedPayloadSchema
>;
