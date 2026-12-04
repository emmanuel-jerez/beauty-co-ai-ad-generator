import type {
  approvals,
  assetDerivatives,
  assetImageRepresentationJobs,
  assetImageRepresentations,
  assetRetrievalProjectionOperations,
  assetRetrievalProjections,
  assets,
  audiences,
  auditEvents,
  blobUploadIntents,
  brandRules,
  claimRules,
  exactCopyCohorts,
  exportPackages,
  funnels,
  generationAttempts,
  generationConceptCooldowns,
  generationExactCopyHashes,
  generationFingerprints,
  generationNoveltyDecisions,
  generationNoveltyReservations,
  generationOutputFileWriteIntents,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationProviderOperations,
  generationReuseAuthorizations,
  generationSources,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  outboxEvents,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "./schema";

/**
 * Row types inferred from the schema, so a column change is a type error at
 * every call site instead of a runtime surprise. `$inferSelect` is what a read
 * returns; `$inferInsert` is what a write accepts, with defaulted and
 * generated columns optional.
 */

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type Asset = typeof assets.$inferSelect;
export type NewAsset = typeof assets.$inferInsert;

export type AssetDerivative = typeof assetDerivatives.$inferSelect;
export type NewAssetDerivative = typeof assetDerivatives.$inferInsert;

export type AssetImageRepresentation =
  typeof assetImageRepresentations.$inferSelect;
export type NewAssetImageRepresentation =
  typeof assetImageRepresentations.$inferInsert;

export type AssetImageRepresentationJob =
  typeof assetImageRepresentationJobs.$inferSelect;
export type NewAssetImageRepresentationJob =
  typeof assetImageRepresentationJobs.$inferInsert;

export type AssetRetrievalProjection =
  typeof assetRetrievalProjections.$inferSelect;
export type NewAssetRetrievalProjection =
  typeof assetRetrievalProjections.$inferInsert;

export type AssetRetrievalProjectionOperation =
  typeof assetRetrievalProjectionOperations.$inferSelect;
export type NewAssetRetrievalProjectionOperation =
  typeof assetRetrievalProjectionOperations.$inferInsert;

export type BlobUploadIntent = typeof blobUploadIntents.$inferSelect;
export type NewBlobUploadIntent = typeof blobUploadIntents.$inferInsert;

export type AuditEvent = typeof auditEvents.$inferSelect;
export type NewAuditEvent = typeof auditEvents.$inferInsert;

export type OutboxEvent = typeof outboxEvents.$inferSelect;
export type NewOutboxEvent = typeof outboxEvents.$inferInsert;

export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;

export type Audience = typeof audiences.$inferSelect;
export type NewAudience = typeof audiences.$inferInsert;

export type Funnel = typeof funnels.$inferSelect;
export type NewFunnel = typeof funnels.$inferInsert;

export type BrandRule = typeof brandRules.$inferSelect;
export type NewBrandRule = typeof brandRules.$inferInsert;

export type ClaimRule = typeof claimRules.$inferSelect;
export type NewClaimRule = typeof claimRules.$inferInsert;

export type PromptTemplate = typeof promptTemplates.$inferSelect;
export type NewPromptTemplate = typeof promptTemplates.$inferInsert;

export type PromptVersion = typeof promptVersions.$inferSelect;
export type NewPromptVersion = typeof promptVersions.$inferInsert;

export type ModelRoute = typeof modelRoutes.$inferSelect;
export type NewModelRoute = typeof modelRoutes.$inferInsert;

export type ModelRouteVersion = typeof modelRouteVersions.$inferSelect;
export type NewModelRouteVersion = typeof modelRouteVersions.$inferInsert;

export type GenerationPolicy = typeof generationPolicies.$inferSelect;
export type NewGenerationPolicy = typeof generationPolicies.$inferInsert;

export type ExactCopyCohort = typeof exactCopyCohorts.$inferSelect;
export type NewExactCopyCohort = typeof exactCopyCohorts.$inferInsert;

export type GenerationWorkflow = typeof generationWorkflows.$inferSelect;
export type NewGenerationWorkflow = typeof generationWorkflows.$inferInsert;

export type GenerationSource = typeof generationSources.$inferSelect;
export type NewGenerationSource = typeof generationSources.$inferInsert;

export type GenerationAttempt = typeof generationAttempts.$inferSelect;
export type NewGenerationAttempt = typeof generationAttempts.$inferInsert;

export type GenerationFingerprint = typeof generationFingerprints.$inferSelect;
export type NewGenerationFingerprint =
  typeof generationFingerprints.$inferInsert;

export type GenerationNoveltyReservation =
  typeof generationNoveltyReservations.$inferSelect;
export type NewGenerationNoveltyReservation =
  typeof generationNoveltyReservations.$inferInsert;

export type GenerationNoveltyDecision =
  typeof generationNoveltyDecisions.$inferSelect;
export type NewGenerationNoveltyDecision =
  typeof generationNoveltyDecisions.$inferInsert;

export type GenerationOutput = typeof generationOutputs.$inferSelect;
export type NewGenerationOutput = typeof generationOutputs.$inferInsert;

export type GenerationOutputFile = typeof generationOutputFiles.$inferSelect;
export type NewGenerationOutputFile = typeof generationOutputFiles.$inferInsert;

export type GenerationOutputFileWriteIntent =
  typeof generationOutputFileWriteIntents.$inferSelect;
export type NewGenerationOutputFileWriteIntent =
  typeof generationOutputFileWriteIntents.$inferInsert;

export type GenerationExactCopyHash =
  typeof generationExactCopyHashes.$inferSelect;
export type NewGenerationExactCopyHash =
  typeof generationExactCopyHashes.$inferInsert;

export type GenerationProviderOperation =
  typeof generationProviderOperations.$inferSelect;
export type NewGenerationProviderOperation =
  typeof generationProviderOperations.$inferInsert;

export type Approval = typeof approvals.$inferSelect;
export type NewApproval = typeof approvals.$inferInsert;

export type GenerationConceptCooldown =
  typeof generationConceptCooldowns.$inferSelect;
export type NewGenerationConceptCooldown =
  typeof generationConceptCooldowns.$inferInsert;

export type GenerationReuseAuthorization =
  typeof generationReuseAuthorizations.$inferSelect;
export type NewGenerationReuseAuthorization =
  typeof generationReuseAuthorizations.$inferInsert;

export type ExportPackage = typeof exportPackages.$inferSelect;
export type NewExportPackage = typeof exportPackages.$inferInsert;
