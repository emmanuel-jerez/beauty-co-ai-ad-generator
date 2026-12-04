import { z } from "zod";

import { sha256ChecksumSchema } from "./asset";
import { outboxEventTypeSchema } from "./outbox";

/** The one app-owned image representation Phase 2 can currently produce. */
export const imageRepresentationKindSchema = z.enum(["visual_profile"]);
export type ImageRepresentationKind = z.infer<
  typeof imageRepresentationKindSchema
>;
export const IMAGE_REPRESENTATION_KINDS = imageRepresentationKindSchema.options;

/** Mutable operational state, deliberately separate from immutable artifacts. */
export const imageRepresentationJobStatusSchema = z.enum([
  "pending",
  "processing",
  "ready",
  "failed",
]);
export type ImageRepresentationJobStatus = z.infer<
  typeof imageRepresentationJobStatusSchema
>;
export const IMAGE_REPRESENTATION_JOB_STATUSES =
  imageRepresentationJobStatusSchema.options;

/** The simpler status the Library exposes to an authorized employee. */
export const imageAiReadinessSchema = z.enum(["pending", "ready", "failed"]);
export type ImageAiReadiness = z.infer<typeof imageAiReadinessSchema>;

export const imageRepresentationIdSchema = z
  .uuid()
  .brand<"ImageRepresentationId">();
export type ImageRepresentationId = z.infer<typeof imageRepresentationIdSchema>;

export const imageRepresentationJobIdSchema = z
  .uuid()
  .brand<"ImageRepresentationJobId">();
export type ImageRepresentationJobId = z.infer<
  typeof imageRepresentationJobIdSchema
>;

export const imageObservationConfidenceSchema = z.enum([
  "low",
  "medium",
  "high",
]);
export type ImageObservationConfidence = z.infer<
  typeof imageObservationConfidenceSchema
>;

const boundedText = z.string().trim().min(1).max(1_000);
const observationSchema = z.object({
  description: boundedText,
  confidence: imageObservationConfidenceSchema,
});

/**
 * A model-derived visual profile. Every field is uncertain observation, never
 * authoritative product, brand, claims, approval, or authorization data.
 */
export const imageVisualProfileSchema = z.object({
  visibleText: z
    .array(
      z.object({
        text: boundedText,
        confidence: imageObservationConfidenceSchema,
      }),
    )
    .max(100),
  subjects: z.array(observationSchema).max(50),
  products: z.array(observationSchema).max(50),
  composition: z.object({
    summary: boundedText,
    focalPoint: boundedText,
    layout: boundedText,
    confidence: imageObservationConfidenceSchema,
  }),
  colors: z
    .array(
      z.object({
        description: boundedText,
        hex: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/u)
          .nullable(),
        confidence: imageObservationConfidenceSchema,
      }),
    )
    .max(24),
  styles: z.array(observationSchema).max(30),
  creativeSignals: z.object({
    funnelStages: z
      .array(
        z.enum([
          "awareness",
          "consideration",
          "conversion",
          "retention",
          "unknown",
        ]),
      )
      .max(5),
    themes: z.array(boundedText).max(30),
    callsToAction: z.array(boundedText).max(20),
    confidence: imageObservationConfidenceSchema,
  }),
  uncertaintyNotes: z.array(boundedText).max(50),
});

export type ImageVisualProfile = z.infer<typeof imageVisualProfileSchema>;

export const imageRepresentationUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type ImageRepresentationUsage = z.infer<
  typeof imageRepresentationUsageSchema
>;

/** One durable request for the current representation of one approved image. */
export const IMAGE_REPRESENTATION_REQUESTED_EVENT_TYPE =
  outboxEventTypeSchema.parse("asset.image_representation.requested");

export const imageRepresentationRequestedPayloadSchema = z.object({
  jobId: imageRepresentationJobIdSchema,
  assetId: z.uuid(),
  sourceChecksumSha256: sha256ChecksumSchema,
  representationVersion: z.string().trim().min(1).max(100),
  retryGeneration: z.number().int().nonnegative(),
});

export type ImageRepresentationRequestedPayload = z.infer<
  typeof imageRepresentationRequestedPayloadSchema
>;

/** Reviewer/admin request to requeue the same failed logical job identity. */
export const imageRepresentationRetrySubmissionSchema = z.object({
  action: z.literal("retry-image-representation"),
  assetId: z.uuid(),
});
