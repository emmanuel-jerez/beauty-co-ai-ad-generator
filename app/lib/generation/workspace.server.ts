import { and, asc, desc, eq, isNull, notExists } from "drizzle-orm";

import { hasAccessScope } from "~/lib/auth/access-scopes";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Database } from "~/lib/db/client.server";
import {
  assets,
  audiences,
  funnels,
  generationAttempts,
  generationOutputFiles,
  generationOutputs,
  generationProviderOperations,
  generationSources,
  generationWorkflows,
  products,
} from "~/lib/db/schema";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { STORAGE_PREVIEW_GRANT_TTL_MS } from "~/lib/storage/storage-policy";
import type { GenerationWorkflowId } from "~/schemas/generation";

export interface GenerationWorkspaceData {
  readonly canConfigureGeneration: boolean;
  readonly products: Array<{ readonly id: string; readonly name: string }>;
  readonly audiences: Array<{ readonly id: string; readonly name: string }>;
  readonly funnels: Array<{
    readonly id: string;
    readonly name: string;
    readonly destination: string;
  }>;
  readonly library: Array<{
    readonly id: string;
    readonly name: string;
    readonly checksumSha256: string | null;
  }>;
  readonly workflowInputs: Array<{
    readonly id: string;
    readonly name: string;
    readonly processingStatus: string;
    readonly checksumSha256: string | null;
  }>;
  readonly recentWorkflows: Array<{
    readonly id: string;
    readonly deliverableKind: string;
    readonly status: string;
    readonly failureCode: string | null;
    readonly createdAt: Date;
  }>;
}

export interface GenerationWorkflowReadModel {
  readonly workflow: typeof generationWorkflows.$inferSelect;
  readonly attempts: Array<typeof generationAttempts.$inferSelect>;
  readonly outputs: Array<typeof generationOutputs.$inferSelect>;
  readonly providerOperations: Array<{
    readonly operationId: string;
    readonly kind: string;
    readonly status: string;
    readonly modelRouteVersionId: string;
    readonly providerResponseId: string | null;
    readonly usage: unknown;
    readonly lastErrorCode: string | null;
  }>;
  readonly sources: Array<{
    readonly kind: string;
    readonly purpose: string;
    readonly selectionMethod: string;
    readonly assetId: string | null;
  }>;
  readonly files: Array<{
    readonly id: string;
    readonly generationOutputId: string;
    readonly itemIndex: number | null;
    readonly contentType: string;
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    readonly read: { readonly url: string; readonly validUntil: number };
  }>;
}

export async function loadGenerationWorkspace(
  db: Database,
  auth: AccessAuthContext,
): Promise<GenerationWorkspaceData> {
  requireCreator(auth);
  const [
    productRows,
    audienceRows,
    funnelRows,
    libraryRows,
    uploadRows,
    workflowRows,
  ] = await Promise.all([
    db
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(eq(products.status, "active"))
      .orderBy(asc(products.name)),
    db
      .select({ id: audiences.id, name: audiences.name })
      .from(audiences)
      .where(eq(audiences.status, "active"))
      .orderBy(asc(audiences.name)),
    db
      .select({
        id: funnels.id,
        name: funnels.name,
        destination: funnels.destination,
      })
      .from(funnels)
      .where(eq(funnels.status, "active"))
      .orderBy(asc(funnels.name)),
    db
      .select({
        id: assets.id,
        name: assets.originalFilename,
        checksumSha256: assets.checksumSha256,
      })
      .from(assets)
      .where(
        and(
          eq(assets.purpose, "library_reference"),
          eq(assets.processingStatus, "ready"),
          eq(assets.referenceStatus, "approved"),
          eq(assets.retentionClass, "permanent"),
          isNull(assets.deletedAt),
        ),
      )
      .orderBy(desc(assets.approvedAt))
      .limit(100),
    db
      .select({
        id: assets.id,
        name: assets.originalFilename,
        processingStatus: assets.processingStatus,
        checksumSha256: assets.checksumSha256,
      })
      .from(assets)
      .where(
        and(
          eq(assets.createdByUserId, auth.userId),
          eq(assets.purpose, "workflow_input"),
          isNull(assets.deletedAt),
          notExists(
            db
              .select({ id: generationSources.id })
              .from(generationSources)
              .where(eq(generationSources.assetId, assets.id)),
          ),
        ),
      )
      .orderBy(desc(assets.createdAt))
      .limit(100),
    db
      .select({
        id: generationWorkflows.id,
        deliverableKind: generationWorkflows.deliverableKind,
        status: generationWorkflows.status,
        failureCode: generationWorkflows.failureCode,
        createdAt: generationWorkflows.createdAt,
      })
      .from(generationWorkflows)
      .where(eq(generationWorkflows.createdByUserId, auth.userId))
      .orderBy(desc(generationWorkflows.createdAt))
      .limit(20),
  ]);
  return {
    canConfigureGeneration: hasAccessScope(auth.scopes, "admin"),
    products: productRows,
    audiences: audienceRows,
    funnels: funnelRows,
    library: libraryRows,
    workflowInputs: uploadRows,
    recentWorkflows: workflowRows,
  };
}

export async function loadGenerationWorkflow(
  db: Database,
  blob: BlobGateway,
  auth: AccessAuthContext,
  workflowId: GenerationWorkflowId,
  now: Date,
): Promise<GenerationWorkflowReadModel> {
  requireCreator(auth);
  const rows = await db
    .select()
    .from(generationWorkflows)
    .where(
      and(
        eq(generationWorkflows.id, workflowId),
        eq(generationWorkflows.createdByUserId, auth.userId),
      ),
    )
    .limit(1);
  const workflow = rows[0];
  if (workflow === undefined)
    throw new Response("Generation workflow not found.", { status: 404 });
  const [attempts, outputs, providerOperations, sources] = await Promise.all([
    db
      .select()
      .from(generationAttempts)
      .where(eq(generationAttempts.generationWorkflowId, workflowId))
      .orderBy(asc(generationAttempts.attemptNumber)),
    db
      .select()
      .from(generationOutputs)
      .where(eq(generationOutputs.generationWorkflowId, workflowId))
      .orderBy(asc(generationOutputs.versionNumber)),
    db
      .select({
        operationId: generationProviderOperations.operationId,
        kind: generationProviderOperations.kind,
        status: generationProviderOperations.status,
        modelRouteVersionId: generationProviderOperations.modelRouteVersionId,
        providerResponseId: generationProviderOperations.providerResponseId,
        usage: generationProviderOperations.usage,
        lastErrorCode: generationProviderOperations.lastErrorCode,
      })
      .from(generationProviderOperations)
      .where(eq(generationProviderOperations.generationWorkflowId, workflowId))
      .orderBy(asc(generationProviderOperations.createdAt)),
    db
      .select({
        kind: generationSources.kind,
        purpose: generationSources.purpose,
        selectionMethod: generationSources.selectionMethod,
        assetId: generationSources.assetId,
      })
      .from(generationSources)
      .where(eq(generationSources.generationWorkflowId, workflowId))
      .orderBy(asc(generationSources.createdAt)),
  ]);
  // A provider result may finish after cancellation wins. Attempts and safe
  // provenance remain visible as durable progress, but generated content is
  // published only after the owner run commits `completed`. Expired/deleted
  // temporary output likewise cannot regain a browser read URL merely because
  // its immutable file row still exists.
  const acceptedAttemptIds = new Set(
    attempts
      .filter((attempt) => attempt.status === "accepted")
      .map((attempt) => attempt.id),
  );
  const visibleOutputs =
    workflow.status === "completed"
      ? outputs.filter(
          (output) =>
            acceptedAttemptIds.has(output.generationAttemptId) &&
            output.deletedAt === null &&
            (output.retentionClass === "permanent" ||
              (output.expiresAt !== null && output.expiresAt > now)),
        )
      : [];
  const visibleOutputIds = new Set(visibleOutputs.map((output) => output.id));
  const files = await db
    .select()
    .from(generationOutputFiles)
    .where(eq(generationOutputFiles.generationWorkflowId, workflowId))
    .orderBy(
      asc(generationOutputFiles.itemIndex),
      asc(generationOutputFiles.id),
    );
  const validUntil = now.getTime() + STORAGE_PREVIEW_GRANT_TTL_MS;
  const readableFiles = await Promise.all(
    files
      .filter((file) => visibleOutputIds.has(file.generationOutputId))
      .map(async (file) => ({
        id: file.id,
        generationOutputId: file.generationOutputId,
        itemIndex: file.itemIndex,
        contentType: file.contentType,
        pixelWidth: file.pixelWidth,
        pixelHeight: file.pixelHeight,
        read: await blob.createReadGrant(file.pathname, validUntil),
      })),
  );
  return {
    workflow,
    attempts,
    outputs: visibleOutputs,
    providerOperations,
    sources,
    files: readableFiles,
  };
}

function requireCreator(auth: AccessAuthContext): void {
  if (!hasAccessScope(auth.scopes, "creator")) {
    throw new Response("Creator access is required.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
}
