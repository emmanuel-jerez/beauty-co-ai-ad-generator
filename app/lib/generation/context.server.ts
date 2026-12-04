import { createHash } from "node:crypto";

import { and, asc, eq, isNull, or } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import {
  assetDerivatives,
  assetImageRepresentations,
  assets,
  audiences,
  brandRules,
  claimRules,
  funnels,
  generationPolicies,
  generationSources,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
} from "~/lib/db/schema";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { sha256ChecksumSchema, type Sha256Checksum } from "~/schemas/asset";
import {
  generationBriefContextSchema,
  generationWorkflowIdSchema,
  type GenerationDeliverableKind,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import {
  generationPolicyConfigSchema,
  modelRouteKeySchema,
  modelRouteParametersSchema,
  type GenerationPolicyConfig,
  type GenerationPolicyId,
  type ModelRouteKey,
  type ModelRouteVersionId,
  type PromptVersionId,
} from "~/schemas/generation-config";

import { generationRuleAuthorityFitsBudget } from "./authority-budget";
import type { GenerationOperationBoundary } from "./operation-boundary.server";

export const GENERATION_TEXT_ROUTE_KEY =
  modelRouteKeySchema.parse("text_default");
export const GENERATION_EMBEDDING_ROUTE_KEY =
  modelRouteKeySchema.parse("embedding");
export const GENERATION_IMAGE_ROUTE_KEY =
  modelRouteKeySchema.parse("image_generation");

export interface ResolvedModelRoute {
  readonly id: ModelRouteVersionId;
  readonly routeKey: ModelRouteKey;
  readonly model: string;
  readonly parameters: ReturnType<typeof modelRouteParametersSchema.parse>;
}

type AssetRow = typeof assets.$inferSelect;
type AssetDerivativeRow = typeof assetDerivatives.$inferSelect;
type GenerationSourceRow = typeof generationSources.$inferSelect;

interface AuthorizedSourceAsset {
  readonly id: AssetRow["id"];
  readonly originalFilename: AssetRow["originalFilename"];
  readonly checksum: NonNullable<AssetRow["checksumSha256"]>;
  readonly pixelWidth: AssetRow["pixelWidth"];
  readonly pixelHeight: AssetRow["pixelHeight"];
  readonly previewPathname: NonNullable<AssetDerivativeRow["pathname"]>;
  readonly previewContentType: NonNullable<AssetDerivativeRow["contentType"]>;
  readonly previewChecksum: NonNullable<AssetDerivativeRow["checksumSha256"]>;
  readonly previewPixelWidth: NonNullable<AssetDerivativeRow["pixelWidth"]>;
  readonly previewPixelHeight: NonNullable<AssetDerivativeRow["pixelHeight"]>;
  readonly previewSizeInBytes: NonNullable<AssetDerivativeRow["sizeInBytes"]>;
}

export interface ResolvedGenerationContext {
  readonly workflowId: GenerationWorkflowId;
  readonly createdByUserId: string;
  readonly deliverableKind: GenerationDeliverableKind;
  readonly briefContext: ReturnType<typeof generationBriefContextSchema.parse>;
  readonly product: {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
  };
  readonly audience: {
    readonly id: string;
    readonly name: string;
    readonly description: string | null;
  };
  readonly funnel: {
    readonly id: string;
    readonly name: string;
    readonly destination: string;
    readonly description: string | null;
  };
  readonly brandRules: readonly string[];
  readonly claimRules: ReadonlyArray<{
    readonly kind: "required" | "prohibited";
    readonly text: string;
  }>;
  readonly promptVersionId: PromptVersionId;
  readonly prompt: string;
  readonly policyId: GenerationPolicyId;
  readonly policy: GenerationPolicyConfig;
  readonly textRoute: ResolvedModelRoute;
  readonly embeddingRoute: ResolvedModelRoute;
  readonly imageRoute: ResolvedModelRoute | null;
  readonly judgeRoute: ResolvedModelRoute | null;
  readonly executionAuthorityHash: Sha256Checksum;
  readonly sourceFacts: readonly unknown[];
  readonly sourceImages: ReadonlyArray<{
    /** Index of the matching fact in `sourceFacts`. */
    readonly sourceIndex: number;
    readonly contentType: "image/jpeg" | "image/png" | "image/webp";
    readonly bytes: Uint8Array;
  }>;
}

/** Resolve and reauthorize all app-owned authority immediately before use. */
export async function resolveGenerationContext(
  db: Database,
  blob: BlobGateway,
  workflowId: GenerationWorkflowId,
  maximumSourceImageBytes: number,
  operationBoundary: GenerationOperationBoundary,
): Promise<ResolvedGenerationContext> {
  const workflowRows = await db
    .select({
      id: generationWorkflows.id,
      createdByUserId: generationWorkflows.createdByUserId,
      deliverableKind: generationWorkflows.deliverableKind,
      briefContext: generationWorkflows.briefContext,
      productId: generationWorkflows.productId,
      audienceId: generationWorkflows.audienceId,
      funnelId: generationWorkflows.funnelId,
    })
    .from(generationWorkflows)
    .where(eq(generationWorkflows.id, workflowId))
    .limit(1);
  const workflow = workflowRows[0];
  if (workflow === undefined) throw terminal("workflow_not_found");
  const briefContext = generationBriefContextSchema.safeParse(
    workflow.briefContext,
  );
  if (
    !briefContext.success ||
    briefContext.data.deliverableKind !== workflow.deliverableKind
  ) {
    throw terminal("workflow_context_invalid");
  }

  const [
    productRows,
    audienceRows,
    funnelRows,
    policyRows,
    brandRows,
    claimRows,
  ] = await Promise.all([
    db
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
      })
      .from(products)
      .where(
        and(eq(products.id, workflow.productId), eq(products.status, "active")),
      )
      .limit(1),
    db
      .select({
        id: audiences.id,
        name: audiences.name,
        description: audiences.description,
      })
      .from(audiences)
      .where(
        and(
          eq(audiences.id, workflow.audienceId),
          eq(audiences.status, "active"),
        ),
      )
      .limit(1),
    db
      .select({
        id: funnels.id,
        name: funnels.name,
        destination: funnels.destination,
        description: funnels.description,
      })
      .from(funnels)
      .where(
        and(eq(funnels.id, workflow.funnelId), eq(funnels.status, "active")),
      )
      .limit(1),
    db
      .select({ id: generationPolicies.id, config: generationPolicies.config })
      .from(generationPolicies)
      .where(eq(generationPolicies.status, "active"))
      .limit(2),
    db
      .select({ text: brandRules.ruleText })
      .from(brandRules)
      .where(eq(brandRules.status, "active"))
      .orderBy(asc(brandRules.createdAt)),
    db
      .select({ kind: claimRules.kind, text: claimRules.claimText })
      .from(claimRules)
      .where(
        and(
          eq(claimRules.status, "active"),
          or(
            isNull(claimRules.productId),
            eq(claimRules.productId, workflow.productId),
          ),
        ),
      )
      .orderBy(asc(claimRules.createdAt)),
  ]);
  const product = productRows[0];
  const audience = audienceRows[0];
  const funnel = funnelRows[0];
  const policyRow = policyRows.length === 1 ? policyRows[0] : undefined;
  const policy = generationPolicyConfigSchema.safeParse(policyRow?.config);
  if (product === undefined || audience === undefined || funnel === undefined)
    throw terminal("governed_context_unavailable");
  if (policyRow === undefined || !policy.success)
    throw terminal("generation_policy_unavailable");
  if (
    !generationRuleAuthorityFitsBudget({
      brandRules: brandRows.map((row) => row.text),
      claimRules: claimRows,
    })
  ) {
    throw terminal("generation_rule_authority_budget_exceeded");
  }

  const promptRows = await db
    .select({ id: promptVersions.id, content: promptVersions.content })
    .from(promptVersions)
    .innerJoin(
      promptTemplates,
      eq(promptTemplates.id, promptVersions.promptTemplateId),
    )
    .where(
      and(
        eq(promptTemplates.deliverableKind, workflow.deliverableKind),
        eq(promptTemplates.status, "active"),
        eq(promptVersions.status, "active"),
      ),
    )
    .limit(2);
  const prompt = promptRows.length === 1 ? promptRows[0] : undefined;
  if (prompt === undefined) throw terminal("prompt_version_unavailable");

  const judgeRouteKey = policy.data.novelty.judgeModelRouteKey;
  const [textRoute, embeddingRoute, imageRoute, judgeRoute] = await Promise.all(
    [
      activeRoute(db, GENERATION_TEXT_ROUTE_KEY, true),
      activeRoute(db, GENERATION_EMBEDDING_ROUTE_KEY, true),
      activeRoute(db, GENERATION_IMAGE_ROUTE_KEY, false),
      judgeRouteKey === undefined
        ? Promise.resolve(null)
        : activeRoute(db, judgeRouteKey, true),
    ],
  );
  if (embeddingRoute.model !== policy.data.novelty.embeddingSpace.model) {
    throw terminal("embedding_route_mismatch");
  }

  const sourceRows = await db
    .select()
    .from(generationSources)
    .where(eq(generationSources.generationWorkflowId, workflowId))
    .orderBy(asc(generationSources.createdAt), asc(generationSources.id));
  const sourceFacts: unknown[] = [];
  const sourceImageAuthorities: unknown[] = [];
  const sourceImages: ResolvedGenerationContext["sourceImages"][number][] = [];
  for (const source of sourceRows) {
    if (source.kind === "pasted_text") {
      sourceFacts.push({
        kind: source.kind,
        purpose: source.purpose,
        text: source.pastedText,
      });
      continue;
    }
    const asset = await authorizeSourceAsset(
      db,
      workflow.createdByUserId,
      source,
      operationBoundary.now(),
    );
    const representationRows =
      source.kind === "library_reference"
        ? await db
            .select({
              markdown: assetImageRepresentations.searchableMarkdown,
              profile: assetImageRepresentations.profile,
            })
            .from(assetImageRepresentations)
            .where(
              and(
                eq(assetImageRepresentations.assetId, asset.id),
                eq(
                  assetImageRepresentations.sourceChecksumSha256,
                  asset.checksum,
                ),
              ),
            )
            .orderBy(asc(assetImageRepresentations.createdAt))
            .limit(1)
        : [];
    const sourceIndex = sourceFacts.length;
    const previewBytes = await blob.readBytes(
      asset.previewPathname,
      maximumSourceImageBytes,
      operationBoundary.blobSignal(),
    );
    const previewChecksum = createHash("sha256")
      .update(previewBytes)
      .digest("hex");
    if (
      previewBytes.byteLength !== asset.previewSizeInBytes ||
      previewChecksum !== asset.previewChecksum
    ) {
      throw terminal("source_preview_integrity_failed");
    }
    sourceFacts.push({
      kind: source.kind,
      purpose: source.purpose,
      selectionMethod: source.selectionMethod,
      assetId: asset.id,
      checksumSha256: asset.checksum,
      filename: asset.originalFilename,
      dimensions: { width: asset.pixelWidth, height: asset.pixelHeight },
      ...(representationRows[0] === undefined
        ? {}
        : { visualProfile: representationRows[0] }),
    });
    sourceImages.push({
      sourceIndex,
      contentType: asset.previewContentType,
      bytes: previewBytes,
    });
    sourceImageAuthorities.push({
      sourceIndex,
      pathname: asset.previewPathname,
      contentType: asset.previewContentType,
      checksumSha256: asset.previewChecksum,
      pixelWidth: asset.previewPixelWidth,
      pixelHeight: asset.previewPixelHeight,
      sizeInBytes: asset.previewSizeInBytes,
    });
  }

  const authority = {
    workflowId: generationWorkflowIdSchema.parse(workflow.id),
    createdByUserId: workflow.createdByUserId,
    deliverableKind: workflow.deliverableKind,
    briefContext: briefContext.data,
    product,
    audience,
    funnel,
    brandRules: brandRows.map((row) => row.text),
    claimRules: claimRows,
    promptVersionId: prompt.id,
    prompt: prompt.content,
    policyId: policyRow.id,
    policy: policy.data,
    textRoute,
    embeddingRoute,
    imageRoute,
    judgeRoute,
    sourceFacts,
  };
  return {
    ...authority,
    executionAuthorityHash: generationExecutionAuthorityHash({
      ...authority,
      sourceImageAuthorities,
    }),
    sourceImages,
  };
}

/** Recheck the exact persisted source identities immediately before every
 * provider operation. Cached evidence may be reused only while current
 * approval, ownership, retention, processing, deletion, and checksum truth
 * still authorizes it. */
export async function reauthorizeGenerationSources(
  db: Database,
  workflowId: GenerationWorkflowId,
  now: Date,
): Promise<void> {
  const workflowRows = await db
    .select({ createdByUserId: generationWorkflows.createdByUserId })
    .from(generationWorkflows)
    .where(eq(generationWorkflows.id, workflowId))
    .limit(1);
  const workflow = workflowRows[0];
  if (workflow === undefined) throw terminal("workflow_not_found");
  const sources = await db
    .select()
    .from(generationSources)
    .where(eq(generationSources.generationWorkflowId, workflowId));
  await Promise.all(
    sources
      .filter((source) => source.kind !== "pasted_text")
      .map((source) =>
        authorizeSourceAsset(db, workflow.createdByUserId, source, now),
      ),
  );
}

async function authorizeSourceAsset(
  db: Database,
  workflowOwnerId: string,
  source: GenerationSourceRow,
  now: Date,
): Promise<AuthorizedSourceAsset> {
  if (source.assetId === null || source.assetChecksumSha256 === null) {
    throw terminal("source_reauthorization_failed");
  }
  const assetRows = await db
    .select({
      id: assets.id,
      ownerId: assets.createdByUserId,
      purpose: assets.purpose,
      originalFilename: assets.originalFilename,
      processingStatus: assets.processingStatus,
      referenceStatus: assets.referenceStatus,
      retentionClass: assets.retentionClass,
      expiresAt: assets.expiresAt,
      checksum: assets.checksumSha256,
      deletedAt: assets.deletedAt,
      pixelWidth: assets.pixelWidth,
      pixelHeight: assets.pixelHeight,
      previewPathname: assetDerivatives.pathname,
      previewContentType: assetDerivatives.contentType,
      previewChecksum: assetDerivatives.checksumSha256,
      previewPixelWidth: assetDerivatives.pixelWidth,
      previewPixelHeight: assetDerivatives.pixelHeight,
      previewSizeInBytes: assetDerivatives.sizeInBytes,
    })
    .from(assets)
    .leftJoin(
      assetDerivatives,
      and(
        eq(assetDerivatives.assetId, assets.id),
        eq(assetDerivatives.kind, "preview"),
      ),
    )
    .where(eq(assets.id, source.assetId))
    .limit(1);
  const asset = assetRows[0];
  if (asset === undefined) throw terminal("source_reauthorization_failed");
  const exactBytes = asset.checksum === source.assetChecksumSha256;
  const common =
    asset.checksum !== null &&
    exactBytes &&
    asset.processingStatus === "ready" &&
    asset.deletedAt === null;
  const eligible =
    source.kind === "library_reference"
      ? common &&
        asset.purpose === "library_reference" &&
        asset.referenceStatus === "approved" &&
        asset.retentionClass === "permanent"
      : common &&
        asset.purpose === "workflow_input" &&
        asset.referenceStatus === "none" &&
        asset.retentionClass === "temporary" &&
        asset.expiresAt !== null &&
        asset.expiresAt > now &&
        asset.ownerId === workflowOwnerId;
  if (
    !eligible ||
    asset.checksum === null ||
    asset.previewPathname === null ||
    asset.previewContentType === null ||
    asset.previewChecksum === null ||
    asset.previewPixelWidth === null ||
    asset.previewPixelHeight === null ||
    asset.previewSizeInBytes === null
  ) {
    throw terminal("source_reauthorization_failed");
  }
  return {
    id: asset.id,
    originalFilename: asset.originalFilename,
    checksum: asset.checksum,
    pixelWidth: asset.pixelWidth,
    pixelHeight: asset.pixelHeight,
    previewPathname: asset.previewPathname,
    previewContentType: asset.previewContentType,
    previewChecksum: asset.previewChecksum,
    previewPixelWidth: asset.previewPixelWidth,
    previewPixelHeight: asset.previewPixelHeight,
    previewSizeInBytes: asset.previewSizeInBytes,
  };
}

/** Stable identity for the exact governed authority and evidence sent to the
 * provider. Provider-operation replay compares this persisted value before
 * any network call. */
export function generationExecutionAuthorityHash(
  authority: unknown,
): Sha256Checksum {
  return sha256ChecksumSchema.parse(
    createHash("sha256").update(canonicalJson(authority)).digest("hex"),
  );
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) {
      throw new Error("Execution authority must be JSON serializable.");
    }
    return encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalJson(nested)}`)
    .join(",")}}`;
}

async function activeRoute(
  db: Database,
  routeKey: ModelRouteKey,
  required: true,
): Promise<ResolvedModelRoute>;
async function activeRoute(
  db: Database,
  routeKey: ModelRouteKey,
  required: false,
): Promise<ResolvedModelRoute | null>;
async function activeRoute(
  db: Database,
  routeKey: ModelRouteKey,
  required: boolean,
): Promise<ResolvedModelRoute | null> {
  const rows = await db
    .select({
      id: modelRouteVersions.id,
      model: modelRouteVersions.model,
      parameters: modelRouteVersions.parameters,
    })
    .from(modelRouteVersions)
    .innerJoin(modelRoutes, eq(modelRoutes.id, modelRouteVersions.modelRouteId))
    .where(
      and(
        eq(modelRoutes.routeKey, routeKey),
        eq(modelRoutes.status, "active"),
        eq(modelRouteVersions.status, "active"),
      ),
    )
    .limit(2);
  if (rows.length !== 1) {
    if (!required && rows.length === 0) return null;
    throw terminal("model_route_unavailable");
  }
  const row = rows[0];
  if (row === undefined) throw terminal("model_route_unavailable");
  return {
    id: row.id,
    routeKey,
    model: row.model,
    parameters: modelRouteParametersSchema.parse(row.parameters),
  };
}

function terminal(
  code: GenerationContextError["code"],
): GenerationContextError {
  return new GenerationContextError(code);
}

export class GenerationContextError extends Error {
  readonly classification = "terminal" as const;
  readonly code:
    | "workflow_not_found"
    | "workflow_context_invalid"
    | "governed_context_unavailable"
    | "generation_policy_unavailable"
    | "generation_rule_authority_budget_exceeded"
    | "prompt_version_unavailable"
    | "model_route_unavailable"
    | "embedding_route_mismatch"
    | "source_reauthorization_failed"
    | "source_preview_integrity_failed";

  constructor(code: GenerationContextError["code"]) {
    super(`Generation context could not be resolved: ${code}.`);
    this.name = "GenerationContextError";
    this.code = code;
  }
}
