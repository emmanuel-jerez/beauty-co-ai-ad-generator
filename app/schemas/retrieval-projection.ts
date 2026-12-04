import { z } from "zod";

import { imageRepresentationIdSchema } from "./image-representation";

export const retrievalProjectionIdSchema = z
  .uuid()
  .brand<"RetrievalProjectionId">();
export type RetrievalProjectionId = z.infer<typeof retrievalProjectionIdSchema>;

export const retrievalProjectionOperationIdSchema = z
  .uuid()
  .brand<"RetrievalProjectionOperationId">();
export type RetrievalProjectionOperationId = z.infer<
  typeof retrievalProjectionOperationIdSchema
>;

export const retrievalProjectionClaimIdSchema = z
  .uuid()
  .brand<"RetrievalProjectionClaimId">();
export type RetrievalProjectionClaimId = z.infer<
  typeof retrievalProjectionClaimIdSchema
>;

export const retrievalProjectionDesiredStateSchema = z.enum([
  "present",
  "absent",
]);
export type RetrievalProjectionDesiredState = z.infer<
  typeof retrievalProjectionDesiredStateSchema
>;
export const RETRIEVAL_PROJECTION_DESIRED_STATES =
  retrievalProjectionDesiredStateSchema.options;

export const retrievalProjectionStatusSchema = z.enum([
  "pending",
  "creating_file",
  "attaching",
  "indexing",
  "ready",
  "removing",
  "absent",
  "failed",
]);
export type RetrievalProjectionStatus = z.infer<
  typeof retrievalProjectionStatusSchema
>;
export const RETRIEVAL_PROJECTION_STATUSES =
  retrievalProjectionStatusSchema.options;

export const retrievalProjectionOperationKindSchema = z.enum([
  "create_file",
  "attach_file",
  "detach_file",
  "delete_file",
]);
export type RetrievalProjectionOperationKind = z.infer<
  typeof retrievalProjectionOperationKindSchema
>;
export const RETRIEVAL_PROJECTION_OPERATION_KINDS =
  retrievalProjectionOperationKindSchema.options;

export const retrievalProjectionOperationStatusSchema = z.enum([
  "pending",
  "succeeded",
  "failed",
]);
export type RetrievalProjectionOperationStatus = z.infer<
  typeof retrievalProjectionOperationStatusSchema
>;
export const RETRIEVAL_PROJECTION_OPERATION_STATUSES =
  retrievalProjectionOperationStatusSchema.options;

export const providerIngestionStatusSchema = z.enum([
  "in_progress",
  "completed",
  "cancelled",
  "failed",
]);
export type ProviderIngestionStatus = z.infer<
  typeof providerIngestionStatusSchema
>;
export const PROVIDER_INGESTION_STATUSES =
  providerIngestionStatusSchema.options;

export const providerObjectIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9_-]+$/u);

export const retrievalEnvironmentSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/u);
export type RetrievalEnvironment = z.infer<typeof retrievalEnvironmentSchema>;

export const vectorStoreIdSchema = providerObjectIdSchema.regex(/^vs_/u);
export type VectorStoreId = z.infer<typeof vectorStoreIdSchema>;

export const retrievalProjectionRequestSchema = z.object({
  projectionId: retrievalProjectionIdSchema,
  representationId: imageRepresentationIdSchema,
});

export const retrievalSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(4_000),
  maxResults: z.number().int().min(1).max(50).default(10),
});
export type RetrievalSearchInput = z.infer<typeof retrievalSearchInputSchema>;

export const exactReferenceLookupSchema = z.object({ assetId: z.uuid() });

export const retrievalCandidateSchema = z.object({
  assetId: z.uuid(),
  representationId: imageRepresentationIdSchema,
  sourceChecksumSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  score: z.number().min(0).max(1).nullable(),
});
export type RetrievalCandidate = z.infer<typeof retrievalCandidateSchema>;
