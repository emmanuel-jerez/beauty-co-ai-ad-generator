import { createHash, randomUUID } from "node:crypto";

import { and, count, eq, inArray } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  assets,
  assetDerivatives,
  auditEvents,
  audiences,
  blobUploadIntents,
  claimRules,
  exactCopyCohorts,
  funnels,
  generationAttempts,
  generationNoveltyDecisions,
  generationOutputFileWriteIntents,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationProviderOperations,
  generationSources,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  outboxEvents,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "~/lib/db/schema";
import { OUTBOX_CLAIM_TIMEOUT_MS } from "~/lib/outbox/dispatch-policy";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import { runOutboxSweep } from "~/lib/outbox/dispatcher.server";
import { OutboxConsumerError } from "~/lib/outbox/outbox-errors.server";
import { createOutboxDao } from "~/lib/outbox/outbox.server";
import {
  OpenAIGenerationError,
  type OpenAIGenerationGateway,
} from "~/lib/openai/openai-generation.server";
import type {
  BlobGateway,
  GeneratedBlobGateway,
} from "~/lib/storage/storage.types";
import {
  generationOutputFileIdSchema,
  generationOutputContentSchema,
  generationVisualNoveltyRepresentationSchema,
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  type GenerationUsage,
  type GenerationVisualNoveltyRepresentation,
} from "~/schemas/generation";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
  modelRouteKeySchema,
  type GenerationPolicyConfig,
  type ModelRouteParameters,
  type ModelRouteKey,
} from "~/schemas/generation-config";
import { outboxEventIdSchema } from "~/schemas/outbox";
import { uploadExpirationClaimIdSchema } from "~/schemas/storage";
import {
  logicalWorkflowLaunchId,
  workflowStepOperationId,
} from "~/lib/workflows/workflow-identity";
import {
  derivativePathname,
  generatedOutputPathname,
  quarantinePathname,
} from "~/lib/storage/storage-paths";

import { runGenerationKernel } from "./kernel.server";
import {
  applyGenerationLaunchEvent,
  GENERATION_CANCELLATION_DELIVERY_FAILURE_CODE,
  GENERATION_LAUNCH_DELIVERY_FAILURE_CODE,
  projectGenerationLaunchTerminalFailure,
  requestGenerationCancellation,
} from "./lifecycle.server";
import { GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY } from "./launch-policy";
import {
  createGenerationOperationBoundary,
  type GenerationOperationBoundary,
} from "./operation-boundary.server";
import {
  beginProviderOperation,
  completeProviderOperation,
  ProviderOperationConflictError,
} from "./provider-operations.server";
import { commitGenerationRequest } from "./request.server";
import {
  loadGenerationWorkflow,
  loadGenerationWorkspace,
} from "./workspace.server";

const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const V1 = configVersionLabelSchema.parse("v1");
const NOW = new Date("2026-08-31T20:00:00.000Z");
const OPERATION_BOUNDARY = createGenerationOperationBoundary({
  now: () => NOW,
});
const USAGE: GenerationUsage = {
  inputTokens: 5,
  outputTokens: 7,
  totalTokens: 12,
};

function checksumOf(
  bytes: Uint8Array,
): ReturnType<typeof sha256ChecksumSchema.parse> {
  return sha256ChecksumSchema.parse(
    createHash("sha256").update(bytes).digest("hex"),
  );
}

function reserved(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

function first<Row>(rows: Row[]): Row {
  const row = rows[0];
  if (row === undefined) throw new Error("expected one inserted row");
  return row;
}

interface BaseFixture {
  readonly user: User;
  readonly auth: AccessAuthContext;
  readonly productId: (typeof products.$inferSelect)["id"];
  readonly audienceId: (typeof audiences.$inferSelect)["id"];
  readonly funnelId: (typeof funnels.$inferSelect)["id"];
}

async function baseFixture(label: string): Promise<BaseFixture> {
  const clerkUserId = reserved(label);
  const user = first(
    await db
      .insert(users)
      .values({
        clerkUserId,
        email: `${clerkUserId}@example.test`,
        displayName: "DB Test Creator",
      })
      .returning(),
  );
  const product = first(
    await db
      .insert(products)
      .values({ name: reserved("product"), createdByUserId: user.id })
      .returning(),
  );
  const audience = first(
    await db
      .insert(audiences)
      .values({ name: reserved("audience"), createdByUserId: user.id })
      .returning(),
  );
  const funnel = first(
    await db
      .insert(funnels)
      .values({
        name: reserved("funnel"),
        destination: "Storefront",
        createdByUserId: user.id,
      })
      .returning(),
  );
  return {
    user,
    auth: {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      scopes: ["creator", "admin"],
      clerkUserId,
      clerkSessionId: reserved("session"),
    },
    productId: product.id,
    audienceId: audience.id,
    funnelId: funnel.id,
  };
}

function policyConfig(
  overrides: {
    readonly attemptBudget?: number;
    readonly concurrent?: number;
    readonly daily?: number;
    readonly judgeModelRouteKey?: ModelRouteKey;
  } = {},
): GenerationPolicyConfig {
  return generationPolicyConfigSchema.parse({
    attemptBudget: overrides.attemptBudget ?? 3,
    novelty: {
      embeddingSpace: {
        model: "embedding-test",
        dimensions: 2,
        distanceFunction: "cosine",
        fingerprintSchemaVersion: V1,
      },
      semanticDistanceThreshold: 0.2,
      comparisonFeatures: ["angle", "hook"],
      ...(overrides.judgeModelRouteKey === undefined
        ? {}
        : { judgeModelRouteKey: overrides.judgeModelRouteKey }),
    },
    quality: { minimumQualityScore: 0.7 },
    retention: {
      outputRetentionDays: 30,
      fingerprintRetentionDays: 180,
      exactCopyProtectionDays: 365,
    },
    budgets: {
      perUserConcurrentWorkflows: overrides.concurrent ?? 5,
      perUserDailyWorkflows: overrides.daily ?? 20,
    },
    quantity: { maximumItemsPerRequest: 10 },
  });
}

async function activePolicy(
  fixture: BaseFixture,
  config = policyConfig(),
): Promise<typeof generationPolicies.$inferSelect> {
  return first(
    await db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        config,
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
}

async function committedQueuedLaunch(label: string): Promise<{
  readonly fixture: BaseFixture;
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly workflowId: (typeof generationWorkflows.$inferSelect)["id"];
  readonly launchEventId: (typeof outboxEvents.$inferSelect)["id"];
}> {
  const fixture = await baseFixture(label);
  const policy = await activePolicy(fixture);
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    {
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: {
        deliverableKind: "advertorial",
        angle: "A queued launch must reach a visible terminal state.",
        supportingClaims: [],
        restrictions: [],
      },
      sources: [],
    },
    NOW,
  );
  return {
    fixture,
    policy,
    workflowId: committed.workflowId,
    launchEventId: committed.launchOutboxEventId,
  };
}

async function expectTerminalLaunchFailure(
  input: Awaited<ReturnType<typeof committedQueuedLaunch>>,
  terminalAt: Date = NOW,
): Promise<void> {
  const [workflowRows, eventRows, workflowRead, workspace, auditRows] =
    await Promise.all([
      db
        .select()
        .from(generationWorkflows)
        .where(eq(generationWorkflows.id, input.workflowId)),
      db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.id, input.launchEventId)),
      loadGenerationWorkflow(
        db,
        unusedBlob,
        input.fixture.auth,
        input.workflowId,
        NOW,
      ),
      loadGenerationWorkspace(db, input.fixture.auth),
      db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.targetId, input.workflowId)),
    ]);
  expect(workflowRows[0]).toMatchObject({
    status: "failed",
    executionBindingKind: "unassigned",
    sdkRunId: null,
    failureCode: GENERATION_LAUNCH_DELIVERY_FAILURE_CODE,
  });
  expect(workflowRows[0]?.terminalAt?.toISOString()).toBe(
    terminalAt.toISOString(),
  );
  expect(eventRows[0]?.status).toBe("failed");
  expect(workflowRead.workflow.status).toBe("failed");
  expect(
    workspace.recentWorkflows.find((row) => row.id === input.workflowId),
  ).toMatchObject({
    status: "failed",
    failureCode: GENERATION_LAUNCH_DELIVERY_FAILURE_CODE,
  });
  expect(auditRows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: "generation.workflow.failed",
        metadata: expect.objectContaining({
          transitionKind: "commit-launch-failed",
          from: "queued",
          to: "failed",
        }),
      }),
    ]),
  );
}

async function activeRoute(
  fixture: BaseFixture,
  routeKey: ModelRouteKey,
  model: string,
): Promise<typeof modelRouteVersions.$inferSelect> {
  const existingRoutes = await db
    .select()
    .from(modelRoutes)
    .where(eq(modelRoutes.routeKey, routeKey))
    .limit(1);
  const route =
    existingRoutes[0] ??
    first(
      await db
        .insert(modelRoutes)
        .values({ routeKey, createdByUserId: fixture.user.id })
        .returning(),
    );
  return first(
    await db
      .insert(modelRouteVersions)
      .values({
        modelRouteId: route.id,
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        model,
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
}

async function activeAdvertorialKernelConfiguration(
  fixture: BaseFixture,
  label: string,
): Promise<{
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly template: typeof promptTemplates.$inferSelect;
  readonly routeVersions: readonly (typeof modelRouteVersions.$inferSelect)[];
}> {
  const policy = await activePolicy(
    fixture,
    policyConfig({ attemptBudget: 1 }),
  );
  const template = first(
    await db
      .insert(promptTemplates)
      .values({
        deliverableKind: "advertorial",
        name: reserved(label),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  await db.insert(promptVersions).values({
    promptTemplateId: template.id,
    versionLabel: V1,
    content: "Write a governed, evidence-grounded advertorial.",
    status: "active",
    createdByUserId: fixture.user.id,
  });
  const routeVersions = await Promise.all([
    activeRoute(
      fixture,
      modelRouteKeySchema.parse("text_default"),
      "text-test",
    ),
    activeRoute(
      fixture,
      modelRouteKeySchema.parse("embedding"),
      "embedding-test",
    ),
  ]);
  return { policy, template, routeVersions };
}

async function retireAdvertorialKernelConfiguration(
  configuration: Awaited<
    ReturnType<typeof activeAdvertorialKernelConfiguration>
  >,
): Promise<void> {
  await db
    .update(generationPolicies)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(generationPolicies.id, configuration.policy.id));
  await db
    .update(promptTemplates)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(promptTemplates.id, configuration.template.id));
  await db
    .update(modelRouteVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(
      inArray(
        modelRouteVersions.id,
        configuration.routeVersions.map((route) => route.id),
      ),
    );
}

async function activeExactCopyCohort(
  fixture: BaseFixture,
): Promise<typeof exactCopyCohorts.$inferSelect> {
  const existing = await db
    .select()
    .from(exactCopyCohorts)
    .where(
      and(
        eq(exactCopyCohorts.canonicalizerVersion, V1),
        eq(exactCopyCohorts.hashAlgorithmVersion, V1),
        eq(exactCopyCohorts.keyVersion, V1),
      ),
    )
    .limit(1);
  const cohort = existing[0];
  if (cohort !== undefined) {
    return first(
      await db
        .update(exactCopyCohorts)
        .set({ status: "current", retiredAt: null })
        .where(eq(exactCopyCohorts.id, cohort.id))
        .returning(),
    );
  }
  return first(
    await db
      .insert(exactCopyCohorts)
      .values({
        canonicalizerVersion: V1,
        hashAlgorithmVersion: V1,
        keyVersion: V1,
        status: "current",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
}

async function runningAdWorkflow(
  fixture: BaseFixture,
  label: string,
): Promise<typeof generationWorkflows.$inferSelect> {
  return first(
    await db
      .insert(generationWorkflows)
      .values({
        createdByUserId: fixture.user.id,
        deliverableKind: "tof_ad",
        productId: fixture.productId,
        audienceId: fixture.audienceId,
        funnelId: fixture.funnelId,
        briefContext: {
          deliverableKind: "tof_ad",
          outputMode: "image_and_copy",
          quantity: 2,
          placements: [
            { name: "Feed A", pixelWidth: 1200, pixelHeight: 1500 },
            { name: "Feed B", aspectRatio: "4:5" },
          ],
          callToAction: "Shop now",
          requiredBadges: ["Dermatologist reviewed"],
          requiredClaims: ["Supports the skin barrier"],
          prohibitedClaims: ["Cures eczema"],
          textOverlayRequirements:
            "Show the required badge and only the approved claim.",
        },
        launchOutboxEventId: outboxEventIdSchema.parse(crypto.randomUUID()),
        status: "running",
        executionBindingKind: "owned",
        sdkRunId: `wrun_db_test_${label}`,
      })
      .returning(),
  );
}

async function attachApprovedImageSource(
  fixture: BaseFixture,
  workflow: typeof generationWorkflows.$inferSelect,
  label: string,
): Promise<{
  readonly pathname: ReturnType<typeof derivativePathname>;
  readonly bytes: Uint8Array;
  readonly assetId: string;
}> {
  const bytes = Uint8Array.from([9, 8, 7, 6]);
  const asset = first(
    await db
      .insert(assets)
      .values({
        createdByUserId: fixture.user.id,
        purpose: "library_reference",
        originalFilename: `${label}.png`,
        contentType: "image/png",
        processingStatus: "ready",
        referenceStatus: "approved",
        retentionClass: "permanent",
        checksumSha256: sha256ChecksumSchema.parse("56".repeat(32)),
        pixelWidth: 800,
        pixelHeight: 800,
        approvedAt: NOW,
        approvedByUserId: fixture.user.id,
      })
      .returning(),
  );
  const pathname = derivativePathname(asset.id, "preview", "image/webp");
  await db.insert(assetDerivatives).values({
    assetId: asset.id,
    kind: "preview",
    pathname,
    contentType: "image/webp",
    pixelWidth: 800,
    pixelHeight: 800,
    sizeInBytes: 4,
    checksumSha256: checksumOf(bytes),
  });
  await db.insert(generationSources).values({
    generationWorkflowId: workflow.id,
    kind: "library_reference",
    purpose: "product_visual",
    selectionMethod: "exact",
    assetId: asset.id,
    assetChecksumSha256: asset.checksumSha256,
  });
  return {
    pathname,
    bytes,
    assetId: asset.id,
  };
}

async function responseStatus(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Response);
    if (error instanceof Response) return error.status;
    throw error;
  }
  throw new Error("expected request to fail with a Response");
}

function requireOperationSignal(signal: AbortSignal | undefined): AbortSignal {
  if (signal === undefined) {
    throw new Error("generation external operation requires a deadline signal");
  }
  return signal;
}

const unusedBlob = {
  async issueUploadToken() {
    throw new Error("generation DB test did not expect an upload token");
  },
  async createReadGrant() {
    throw new Error("generation DB test did not expect a read grant");
  },
  async head() {
    throw new Error("generation DB test did not expect Blob metadata");
  },
  async headIfExists(
    _pathname: Parameters<BlobGateway["headIfExists"]>[0],
    signal?: AbortSignal,
  ) {
    requireOperationSignal(signal);
    return null;
  },
  async delete() {},
  async readBytes(
    _pathname: Parameters<BlobGateway["readBytes"]>[0],
    _maximumBytes: number,
    signal?: AbortSignal,
  ) {
    requireOperationSignal(signal);
    throw new Error("generation DB test did not expect source bytes");
  },
  async writeBytes() {},
  async writeGeneratedBytes(
    _write: Parameters<GeneratedBlobGateway["writeGeneratedBytes"]>[0],
    signal?: AbortSignal,
  ) {
    requireOperationSignal(signal);
  },
} satisfies BlobGateway & GeneratedBlobGateway;

function trackingGeneratedBlob(
  writtenPaths: string[],
): BlobGateway & GeneratedBlobGateway {
  return {
    ...unusedBlob,
    async writeGeneratedBytes(
      write: Parameters<GeneratedBlobGateway["writeGeneratedBytes"]>[0],
      signal?: AbortSignal,
    ) {
      requireOperationSignal(signal);
      writtenPaths.push(write.pathname);
    },
  } satisfies BlobGateway & GeneratedBlobGateway;
}

function storedGeneratedBlob(
  writtenPaths: string[],
  grantedPaths: string[],
  seededBytes: ReadonlyMap<string, Uint8Array> = new Map(),
): BlobGateway & GeneratedBlobGateway {
  const bytesByPathname = new Map(seededBytes);
  return {
    ...unusedBlob,
    async createReadGrant(
      pathname: Parameters<BlobGateway["createReadGrant"]>[0],
      validUntil = NOW.getTime() + 60_000,
    ) {
      grantedPaths.push(pathname);
      return {
        url: `https://blob.example.test/${pathname}`,
        validUntil,
      };
    },
    async readBytes(pathname, _maximumBytes, signal) {
      requireOperationSignal(signal);
      const bytes = bytesByPathname.get(pathname);
      if (bytes === undefined)
        throw new Error("expected generated image bytes");
      return bytes;
    },
    async writeGeneratedBytes(
      write: Parameters<GeneratedBlobGateway["writeGeneratedBytes"]>[0],
      signal?: AbortSignal,
    ) {
      requireOperationSignal(signal);
      writtenPaths.push(write.pathname);
      bytesByPathname.set(write.pathname, Uint8Array.from(write.bytes));
    },
  } satisfies BlobGateway & GeneratedBlobGateway;
}

class SuccessfulProvider implements OpenAIGenerationGateway {
  readonly calls: string[] = [];

  constructor(
    private readonly afterStructured?: (
      outputName: string,
    ) => void | Promise<void>,
    private readonly generatedOutput: unknown = {
      deliverableKind: "advertorial",
      headline: "A calmer barrier routine",
      sections: [{ body: "Complete governed narrative copy." }],
    },
    private readonly candidateSummary = "A distinct barrier-first story",
    private readonly embeddingValue: readonly number[] = [1, 0],
    private readonly responseIdNamespace = "",
  ) {}

  async structured<T>(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
    readonly untrustedImages?: ReadonlyArray<{
      readonly contentType: "image/jpeg" | "image/png" | "image/webp";
      readonly bytes: Uint8Array;
    }>;
    readonly outputName: string;
    readonly outputSchema: z.ZodType<T>;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly value: T;
    readonly usage: GenerationUsage;
  }> {
    requireOperationSignal(input.signal);
    this.calls.push(input.outputName);
    await this.afterStructured?.(input.outputName);
    const raw: unknown =
      input.outputName === "generation_candidate_direction"
        ? {
            summary: this.candidateSummary,
            keyElements: ["barrier"],
          }
        : input.outputName === "generation_output"
          ? this.generatedOutput
          : input.outputName === "generation_visual_novelty_representation"
            ? {
                images: [
                  {
                    attachmentIndex: 0,
                    itemIndex: 0,
                    summary: "A product-led feed image.",
                    visibleText: ["Dermatologist reviewed"],
                    subjects: ["Product package"],
                    productDepictions: ["Front-facing package"],
                    composition: "Centered package with open negative space.",
                    colors: ["White", "Blue"],
                    styles: ["Clean studio photograph"],
                  },
                  {
                    attachmentIndex: 1,
                    itemIndex: 1,
                    summary: "A second product-led feed image.",
                    visibleText: ["Supports the skin barrier"],
                    subjects: ["Product package"],
                    productDepictions: ["Angled package"],
                    composition: "Package at left with copy space at right.",
                    colors: ["White", "Blue"],
                    styles: ["Clean studio photograph"],
                  },
                ],
              }
            : input.outputName === "generation_novelty_judge"
              ? { verdict: "different" }
              : {
                  qualityScore: 0.9,
                  qualityFloorPassed: true,
                  brandSafetyPassed: true,
                  brandSafetyFindings: [],
                  claimsCompliancePassed: true,
                  claimsFindings: [],
                };
    return {
      responseId: `resp_${this.responseIdNamespace}${input.outputName}`,
      value: input.outputSchema.parse(raw),
      usage: USAGE,
    };
  }

  async embedding(input: Parameters<OpenAIGenerationGateway["embedding"]>[0]) {
    requireOperationSignal(input.signal);
    this.calls.push(`embedding:${input.operationId}`);
    return {
      responseId: `embedding:${input.operationId}`,
      embedding: this.embeddingValue,
      usage: USAGE,
    };
  }

  async image(
    input: Parameters<OpenAIGenerationGateway["image"]>[0],
  ): Promise<Awaited<ReturnType<OpenAIGenerationGateway["image"]>>> {
    requireOperationSignal(input.signal);
    throw new Error("advertorial generation must not call the image lane");
  }
}

class AdImageProvider extends SuccessfulProvider {
  private imageCalls = 0;
  readonly imageRequests: Array<
    Parameters<OpenAIGenerationGateway["image"]>[0]
  > = [];

  constructor(
    candidateSummary: string,
    embeddingValue: readonly number[],
    private readonly failAtImage?: number,
  ) {
    super(
      undefined,
      {
        deliverableKind: "tof_ad",
        items: [
          {
            placementName: "Feed A",
            copy: {
              headline: "A calm first hook",
              primaryText: "Governed first-item copy.",
              callToAction: "Shop now",
            },
            imageDirection: "First governed image direction",
          },
          {
            placementName: "Feed B",
            copy: {
              headline: "A calm second hook",
              primaryText: "Governed second-item copy.",
              callToAction: "Shop now",
            },
            imageDirection: "Second governed image direction",
          },
        ],
      },
      candidateSummary,
      embeddingValue,
    );
  }

  override async image(
    input: Parameters<OpenAIGenerationGateway["image"]>[0],
  ): Promise<Awaited<ReturnType<OpenAIGenerationGateway["image"]>>> {
    requireOperationSignal(input.signal);
    this.imageCalls += 1;
    this.imageRequests.push(input);
    this.calls.push(`image:${String(this.imageCalls)}`);
    if (this.imageCalls === this.failAtImage) {
      throw new OpenAIGenerationError(
        "terminal",
        "provider_request_rejected",
        "Injected terminal second-image failure.",
      );
    }
    return {
      responseId: `resp_image_${String(this.imageCalls)}`,
      bytes: Uint8Array.from([this.imageCalls, 2, 3, 4]),
      contentType: "image/png",
      pixelWidth: 1200,
      pixelHeight: 1500,
      usage: { ...USAGE, imageCount: 1 },
    };
  }
}

class PlacementMismatchingAdProvider extends AdImageProvider {
  override async image(
    input: Parameters<OpenAIGenerationGateway["image"]>[0],
  ): Promise<Awaited<ReturnType<OpenAIGenerationGateway["image"]>>> {
    const generated = await super.image(input);
    return { ...generated, pixelWidth: 1200, pixelHeight: 1200 };
  }
}

class VisualRejectingAdProvider extends AdImageProvider {
  evaluatedImages: ReadonlyArray<{
    readonly contentType: "image/jpeg" | "image/png" | "image/webp";
    readonly bytes: Uint8Array;
  }> = [];
  evaluationReference: unknown;

  override async structured<T>(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
    readonly untrustedImages?: ReadonlyArray<{
      readonly contentType: "image/jpeg" | "image/png" | "image/webp";
      readonly bytes: Uint8Array;
    }>;
    readonly outputName: string;
    readonly outputSchema: z.ZodType<T>;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly value: T;
    readonly usage: GenerationUsage;
  }> {
    requireOperationSignal(input.signal);
    if (input.outputName !== "generation_evaluation") {
      const result = await super.structured(input);
      return input.outputName === "generation_output"
        ? {
            ...result,
            responseId: `resp_generation_output_visual_${input.operationId}`,
          }
        : result;
    }
    this.calls.push(input.outputName);
    this.evaluatedImages = (input.untrustedImages ?? []).map((image) => ({
      contentType: image.contentType,
      bytes: Uint8Array.from(image.bytes),
    }));
    this.evaluationReference = input.untrustedReference;
    return {
      responseId: "resp_generation_evaluation_visual_rejection",
      value: input.outputSchema.parse({
        qualityScore: 0.9,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: false,
        claimsFindings: ["Generated visual omits the required badge."],
      }),
      usage: USAGE,
    };
  }
}

class RepeatedVisualAdProvider extends AdImageProvider {
  private candidateCalls = 0;
  private outputCalls = 0;
  private embeddingCalls = 0;
  private outputJudgeCalls = 0;
  readonly embeddingValues: string[] = [];
  readonly visualRepresentationImages: number[][][] = [];
  readonly outputJudgeImages: number[][][] = [];

  override async structured<T>(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
    readonly untrustedImages?: ReadonlyArray<{
      readonly contentType: "image/jpeg" | "image/png" | "image/webp";
      readonly bytes: Uint8Array;
    }>;
    readonly outputName: string;
    readonly outputSchema: z.ZodType<T>;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly value: T;
    readonly usage: GenerationUsage;
  }> {
    requireOperationSignal(input.signal);
    if (input.outputName === "generation_candidate_direction") {
      this.candidateCalls += 1;
      this.calls.push(input.outputName);
      return {
        responseId: `resp_candidate_${String(this.candidateCalls)}`,
        value: input.outputSchema.parse({
          summary: `Distinct candidate ${String(this.candidateCalls)}`,
          angle: `Angle ${String(this.candidateCalls)}`,
          hook: `Hook ${String(this.candidateCalls)}`,
          keyElements: [`element-${String(this.candidateCalls)}`],
        }),
        usage: USAGE,
      };
    }
    if (input.outputName === "generation_output") {
      this.outputCalls += 1;
      this.calls.push(input.outputName);
      const suffix = String(this.outputCalls);
      return {
        responseId: `resp_output_${suffix}`,
        value: input.outputSchema.parse({
          deliverableKind: "tof_ad",
          items: [
            {
              placementName: "Feed A",
              copy: {
                headline: `First hook ${suffix}`,
                primaryText: `First distinct copy ${suffix}.`,
                callToAction: "Shop now",
              },
              imageDirection: `First direction ${suffix}`,
            },
            {
              placementName: "Feed B",
              copy: {
                headline: `Second hook ${suffix}`,
                primaryText: `Second distinct copy ${suffix}.`,
                callToAction: "Shop now",
              },
              imageDirection: `Second direction ${suffix}`,
            },
          ],
        }),
        usage: USAGE,
      };
    }
    if (input.outputName === "generation_visual_novelty_representation") {
      this.calls.push(input.outputName);
      this.visualRepresentationImages.push(
        (input.untrustedImages ?? []).map((image) => [...image.bytes]),
      );
      return {
        responseId: `resp_visual_${String(this.visualRepresentationImages.length)}`,
        value: input.outputSchema.parse(repeatedVisualRepresentation()),
        usage: USAGE,
      };
    }
    if (input.outputName === "generation_novelty_judge") {
      this.calls.push(input.outputName);
      const isOutput = isOutputNoveltyJudgeReference(input.untrustedReference);
      if (isOutput) {
        this.outputJudgeCalls += 1;
        this.outputJudgeImages.push(
          (input.untrustedImages ?? []).map((image) => [...image.bytes]),
        );
      }
      return {
        responseId: `resp_novelty_${String(this.calls.length)}`,
        value: input.outputSchema.parse({
          verdict:
            isOutput && this.outputJudgeCalls === 1 ? "similar" : "different",
        }),
        usage: USAGE,
      };
    }
    return super.structured(input);
  }

  override async embedding(
    input: Parameters<OpenAIGenerationGateway["embedding"]>[0],
  ) {
    requireOperationSignal(input.signal);
    this.embeddingCalls += 1;
    this.calls.push(`embedding:${input.operationId}`);
    this.embeddingValues.push(input.value);
    const embeddings = [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, 1],
    ] as const;
    const embedding = embeddings[this.embeddingCalls - 1];
    if (embedding === undefined) throw new Error("unexpected embedding call");
    return {
      responseId: `embedding:${input.operationId}`,
      embedding,
      usage: USAGE,
    };
  }
}

function repeatedVisualRepresentation(): GenerationVisualNoveltyRepresentation {
  return {
    images: [
      {
        attachmentIndex: 0,
        itemIndex: 0,
        summary: "The same near-identical product visual.",
        visibleText: ["Dermatologist reviewed"],
        subjects: ["Product package"],
        productDepictions: ["Front-facing package"],
        composition: "Centered package with open negative space.",
        colors: ["White", "Blue"],
        styles: ["Clean studio photograph"],
      },
      {
        attachmentIndex: 1,
        itemIndex: 1,
        summary: "The same near-identical secondary product visual.",
        visibleText: ["Supports the skin barrier"],
        subjects: ["Product package"],
        productDepictions: ["Angled package"],
        composition: "Package at left with copy space at right.",
        colors: ["White", "Blue"],
        styles: ["Clean studio photograph"],
      },
    ],
  };
}

function isOutputNoveltyJudgeReference(value: unknown): boolean {
  if (typeof value !== "object" || value === null || !("current" in value)) {
    return false;
  }
  const current = value.current;
  return (
    typeof current === "object" &&
    current !== null &&
    "contract" in current &&
    current.contract === "generation_output_novelty_evidence_v1"
  );
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("shared generation kernel against Postgres", () => {
  it("projects exhausted launch delivery into a visible terminal workflow", async () => {
    const input = await committedQueuedLaunch("launch-exhausted");
    try {
      const summary = await runOutboxSweep(db, {
        ...GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch,
        inProcessConsumerRetries: 0,
        maxAttempts: 1,
        now: NOW,
        consumer: (event) =>
          Effect.fail(
            new OutboxConsumerError({
              classification: "transient",
              eventId: event.id,
              eventType: event.eventType,
              message: "The durable generation launch was not confirmed.",
            }),
          ),
        projectTerminalFailure: projectGenerationLaunchTerminalFailure,
      });

      expect(summary.dispatch.failed).toBeGreaterThanOrEqual(1);
      await expectTerminalLaunchFailure(input);
    } finally {
      await db
        .update(generationPolicies)
        .set({ status: "retired", retiredAt: NOW })
        .where(eq(generationPolicies.id, input.policy.id));
    }
  });

  it("projects an exhausted abandoned launch claim into the same terminal workflow state", async () => {
    const input = await committedQueuedLaunch("launch-abandoned");
    try {
      const dao = createOutboxDao(db);
      const claimed = await dao.claimDueEvents({
        eventTypes: [GENERATION_RUN_REQUESTED_EVENT_TYPE],
        limit: 1,
      });
      expect(claimed.map((event) => event.id)).toEqual([input.launchEventId]);
      await db
        .update(outboxEvents)
        .set({ claimedAt: NOW })
        .where(eq(outboxEvents.id, input.launchEventId));

      const terminalAt = new Date(NOW.getTime() + OUTBOX_CLAIM_TIMEOUT_MS + 1);
      const summary = await runOutboxSweep(db, {
        ...GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch,
        maxAttempts: 1,
        now: terminalAt,
        consumer: () =>
          Effect.die(
            new Error("an exhausted stalled claim must not be consumed"),
          ),
        projectTerminalFailure: projectGenerationLaunchTerminalFailure,
      });

      expect(summary.reconciled.failed).toBeGreaterThanOrEqual(1);
      await expectTerminalLaunchFailure(input, terminalAt);
    } finally {
      await db
        .update(generationPolicies)
        .set({ status: "retired", retiredAt: NOW })
        .where(eq(generationPolicies.id, input.policy.id));
    }
  });

  it("commits cancellation recovery work and releases capacity if delivery exhausts", async () => {
    const input = await committedQueuedLaunch("cancellation-exhausted");
    try {
      await applyGenerationLaunchEvent(db, {
        workflowId: input.workflowId,
        event: { type: "claim-execution", sdkRunId: "wrun_cancel_db_test" },
        now: NOW,
      });
      await requestGenerationCancellation(db, {
        workflowId: input.workflowId,
        cancellationActorUserId: input.fixture.user.id,
        now: NOW,
      });

      const [requested, cancellationEvents] = await Promise.all([
        db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, input.workflowId)),
        db
          .select()
          .from(outboxEvents)
          .where(
            and(
              eq(
                outboxEvents.eventType,
                GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
              ),
              eq(
                outboxEvents.idempotencyKey,
                outboxIdempotencyKey({
                  eventType: GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
                  parts: [input.workflowId],
                }),
              ),
            ),
          ),
      ]);
      expect(requested[0]).toMatchObject({ status: "cancel-requested" });
      expect(cancellationEvents).toHaveLength(1);
      expect(cancellationEvents[0]?.payload).toEqual({
        workflowId: input.workflowId,
      });

      const summary = await runOutboxSweep(db, {
        ...GENERATION_LAUNCH_OUTBOX_WORKLOAD_POLICY.dispatch,
        eventTypes: [GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE],
        inProcessConsumerRetries: 0,
        maxAttempts: 1,
        now: NOW,
        consumer: (event) =>
          Effect.fail(
            new OutboxConsumerError({
              classification: "transient",
              eventId: event.id,
              eventType: event.eventType,
              message: "The durable generation cancellation was not confirmed.",
            }),
          ),
        projectTerminalFailure: projectGenerationLaunchTerminalFailure,
      });

      expect(summary.dispatch.failed).toBe(1);
      const failed = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, input.workflowId)),
      );
      expect(failed).toMatchObject({
        status: "failed",
        failureCode: GENERATION_CANCELLATION_DELIVERY_FAILURE_CODE,
        terminalAt: NOW,
      });
    } finally {
      await db
        .update(generationPolicies)
        .set({ status: "retired", retiredAt: NOW })
        .where(eq(generationPolicies.id, input.policy.id));
    }
  });

  it("persists one accepted, novelty-gated output and replays without provider effects", async () => {
    const fixture = await baseFixture("kernel");
    const judgeModelRouteKey = modelRouteKeySchema.parse(
      `db_test_judge_${randomUUID().replaceAll("-", "")}`,
    );
    const policy = await activePolicy(
      fixture,
      policyConfig({ judgeModelRouteKey }),
    );
    const template = first(
      await db
        .insert(promptTemplates)
        .values({
          deliverableKind: "advertorial",
          name: reserved("prompt"),
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(promptVersions).values({
      promptTemplateId: template.id,
      versionLabel: V1,
      content: "Write a governed, evidence-grounded advertorial.",
      status: "active",
      createdByUserId: fixture.user.id,
    });
    const adTemplate = first(
      await db
        .insert(promptTemplates)
        .values({
          deliverableKind: "tof_ad",
          name: reserved("ad_prompt"),
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(promptVersions).values({
      promptTemplateId: adTemplate.id,
      versionLabel: V1,
      content: "Write two governed TOF ad concepts and image directions.",
      status: "active",
      createdByUserId: fixture.user.id,
    });
    const textRouteVersion = await activeRoute(
      fixture,
      modelRouteKeySchema.parse("text_default"),
      "text-test",
    );
    const embeddingRouteVersion = await activeRoute(
      fixture,
      modelRouteKeySchema.parse("embedding"),
      "embedding-test",
    );
    const imageRouteVersion = await activeRoute(
      fixture,
      modelRouteKeySchema.parse("image_generation"),
      "image-test",
    );
    const judgeRouteVersion = await activeRoute(
      fixture,
      judgeModelRouteKey,
      "judge-test",
    );
    const cohort = await activeExactCopyCohort(fixture);
    const launchOutboxEventId = outboxEventIdSchema.parse(crypto.randomUUID());
    const workflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "The barrier story",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId,
          status: "running",
          executionBindingKind: "owned",
          sdkRunId: "wrun_db_test_kernel",
        })
        .returning(),
    );
    const sourceAsset = first(
      await db
        .insert(assets)
        .values({
          createdByUserId: fixture.user.id,
          purpose: "library_reference",
          originalFilename: "db-test-approved-source.png",
          contentType: "image/png",
          processingStatus: "ready",
          referenceStatus: "approved",
          retentionClass: "permanent",
          checksumSha256: sha256ChecksumSchema.parse("12".repeat(32)),
          pixelWidth: 1200,
          pixelHeight: 628,
          approvedAt: NOW,
          approvedByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(assetDerivatives).values({
      assetId: sourceAsset.id,
      kind: "preview",
      pathname: derivativePathname(sourceAsset.id, "preview", "image/webp"),
      contentType: "image/webp",
      pixelWidth: 1200,
      pixelHeight: 628,
      sizeInBytes: 3,
      checksumSha256: checksumOf(Uint8Array.from([1, 2, 3])),
    });
    await db.insert(generationSources).values({
      generationWorkflowId: workflow.id,
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "exact",
      assetId: sourceAsset.id,
      assetChecksumSha256: sourceAsset.checksumSha256,
    });
    const provider = new SuccessfulProvider();
    const sourceBlob = {
      ...unusedBlob,
      async readBytes(
        _pathname: Parameters<BlobGateway["readBytes"]>[0],
        _maximumBytes: number,
        signal?: AbortSignal,
      ) {
        requireOperationSignal(signal);
        return Uint8Array.from([1, 2, 3]);
      },
    } satisfies BlobGateway & GeneratedBlobGateway;
    const input = {
      db,
      blob: sourceBlob,
      exactCopyKeys: {
        resolve: (version: string) =>
          version === V1 ? Uint8Array.from({ length: 32 }, () => 9) : undefined,
      },
      workflowId: workflow.id,
      launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
      now: NOW,
      operationBoundary: OPERATION_BOUNDARY,
      provider,
    };

    const chunkResults = [];
    let result;
    do {
      const callsBefore = provider.calls.length;
      result = await runGenerationKernel({
        ...input,
        maximumProviderOperations: 1,
      });
      chunkResults.push(result.status);
      expect(provider.calls.length - callsBefore).toBeLessThanOrEqual(1);
    } while (result.status === "continue");
    expect(result).toEqual({
      status: "completed",
      outputId: expect.any(String),
    });
    expect(chunkResults).toEqual([
      "continue",
      "continue",
      "continue",
      "continue",
      "continue",
      "continue",
      "completed",
    ]);
    expect(provider.calls).toHaveLength(7);
    expect(
      provider.calls.filter((call) => call === "generation_novelty_judge"),
    ).toHaveLength(2);
    const corruptPreviewWorkflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "Corrupt preview bytes must fail before provider work",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
          status: "running",
          executionBindingKind: "owned",
          sdkRunId: "wrun_db_test_corrupt_preview",
        })
        .returning(),
    );
    await db.insert(generationSources).values({
      generationWorkflowId: corruptPreviewWorkflow.id,
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "exact",
      assetId: sourceAsset.id,
      assetChecksumSha256: sourceAsset.checksumSha256,
    });
    const corruptPreviewProvider = new SuccessfulProvider();
    await expect(
      runGenerationKernel({
        ...input,
        blob: {
          ...sourceBlob,
          async readBytes(_pathname, _maximumBytes, signal) {
            requireOperationSignal(signal);
            return Uint8Array.from([3, 2, 1]);
          },
        },
        workflowId: corruptPreviewWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          corruptPreviewWorkflow.launchOutboxEventId,
        ),
        provider: corruptPreviewProvider,
      }),
    ).resolves.toEqual({
      status: "failed",
      failureCode: "source_preview_integrity_failed",
    });
    expect(corruptPreviewProvider.calls).toEqual([]);
    const [attemptRows, outputRows, decisionRows, operationRows] =
      await Promise.all([
        db
          .select()
          .from(generationAttempts)
          .where(eq(generationAttempts.generationWorkflowId, workflow.id)),
        db
          .select()
          .from(generationOutputs)
          .where(eq(generationOutputs.generationWorkflowId, workflow.id)),
        db
          .select()
          .from(generationNoveltyDecisions)
          .where(
            eq(generationNoveltyDecisions.generationWorkflowId, workflow.id),
          ),
        db
          .select()
          .from(generationProviderOperations)
          .where(
            eq(generationProviderOperations.generationWorkflowId, workflow.id),
          ),
      ]);
    expect(attemptRows).toHaveLength(1);
    expect(attemptRows[0]?.status).toBe("accepted");
    expect(outputRows).toHaveLength(1);
    expect(decisionRows.map((row) => row.stage).sort()).toEqual([
      "candidate_direction",
      "output",
    ]);
    expect(
      decisionRows.every((row) =>
        row.evidence.notes.includes(`judge_model_route:${judgeModelRouteKey}`),
      ),
    ).toBe(true);
    expect(operationRows).toHaveLength(7);
    expect(
      operationRows.filter(
        (row) =>
          row.kind === "judge" &&
          row.modelRouteVersionId === judgeRouteVersion.id,
      ),
    ).toHaveLength(2);

    const output = first(outputRows);
    const fileId = generationOutputFileIdSchema.parse(randomUUID());
    const pathname = generatedOutputPathname({
      workflowId: workflow.id,
      outputId: output.id,
      fileId,
      contentType: "image/png",
    });
    await db.insert(generationOutputFiles).values({
      id: fileId,
      generationOutputId: output.id,
      generationWorkflowId: workflow.id,
      kind: "image",
      itemIndex: 0,
      pathname,
      contentType: "image/png",
      pixelWidth: 1200,
      pixelHeight: 628,
      sizeInBytes: 256,
      checksumSha256: sha256ChecksumSchema.parse("cd".repeat(32)),
    });

    const runningRead = await loadGenerationWorkflow(
      db,
      unusedBlob,
      fixture.auth,
      workflow.id,
      NOW,
    );
    expect(runningRead.outputs).toEqual([]);
    expect(runningRead.files).toEqual([]);

    await applyGenerationLaunchEvent(db, {
      workflowId: workflow.id,
      event: {
        type: "complete-successfully",
        sdkRunId: "wrun_db_test_kernel",
      },
      now: NOW,
    });
    const grantedPaths: string[] = [];
    const readableBlob = {
      ...unusedBlob,
      async createReadGrant(
        requestedPathname: Parameters<BlobGateway["createReadGrant"]>[0],
        validUntil = NOW.getTime() + 60_000,
      ) {
        grantedPaths.push(requestedPathname);
        return {
          url: `https://blob.example.test/${requestedPathname}`,
          validUntil,
        };
      },
    } satisfies BlobGateway & GeneratedBlobGateway;
    const completedRead = await loadGenerationWorkflow(
      db,
      readableBlob,
      fixture.auth,
      workflow.id,
      NOW,
    );
    expect(completedRead.outputs.map((row) => row.id)).toEqual([output.id]);
    expect(completedRead.files.map((row) => row.id)).toEqual([fileId]);
    expect(grantedPaths).toEqual([pathname]);

    const laterImageFailureWorkflow = await runningAdWorkflow(
      fixture,
      "later_image_failure",
    );
    const laterImageWrittenPaths: string[] = [];
    const laterImageBlob = trackingGeneratedBlob(laterImageWrittenPaths);
    const laterImageProvider = new AdImageProvider(
      "A two-item ad direction whose second image fails",
      [0, 1],
      2,
    );
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: laterImageFailureWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          laterImageFailureWorkflow.launchOutboxEventId,
        ),
        provider: laterImageProvider,
        blob: laterImageBlob,
      }),
    ).resolves.toEqual({
      status: "failed",
      failureCode: "provider_request_rejected",
    });
    const laterImageIntents = await db
      .select()
      .from(generationOutputFileWriteIntents)
      .where(
        eq(
          generationOutputFileWriteIntents.generationWorkflowId,
          laterImageFailureWorkflow.id,
        ),
      );
    expect(laterImageWrittenPaths).toHaveLength(1);
    expect(laterImageIntents).toHaveLength(1);
    expect(laterImageIntents[0]).toMatchObject({
      pathname: laterImageWrittenPaths[0],
      generationAttemptId: expect.any(String),
      itemIndex: 0,
      expiresAt: new Date("2026-09-30T20:00:00.000Z"),
    });
    expect(
      await db
        .select()
        .from(generationOutputs)
        .where(
          eq(
            generationOutputs.generationWorkflowId,
            laterImageFailureWorkflow.id,
          ),
        ),
    ).toEqual([]);

    const placementMismatchWorkflow = await runningAdWorkflow(
      fixture,
      "placement_mismatch",
    );
    const placementMismatchWrittenPaths: string[] = [];
    const placementMismatchProvider = new PlacementMismatchingAdProvider(
      "A two-item ad direction with a mismatched generated raster",
      [1, 0],
    );
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: placementMismatchWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          placementMismatchWorkflow.launchOutboxEventId,
        ),
        provider: placementMismatchProvider,
        blob: trackingGeneratedBlob(placementMismatchWrittenPaths),
      }),
    ).resolves.toEqual({
      status: "failed",
      failureCode: "generated_image_placement_mismatch",
    });
    expect(placementMismatchProvider.imageRequests).toHaveLength(1);
    expect(placementMismatchProvider.imageRequests[0]).toMatchObject({
      parameters: { imageSize: "1200x1500" },
      untrustedReference: {
        generatedItem: {
          requestedPlacement: {
            name: "Feed A",
            pixelWidth: 1200,
            pixelHeight: 1500,
          },
        },
      },
    });
    expect(placementMismatchWrittenPaths).toEqual([]);
    expect(
      await db
        .select()
        .from(generationOutputFileWriteIntents)
        .where(
          eq(
            generationOutputFileWriteIntents.generationWorkflowId,
            placementMismatchWorkflow.id,
          ),
        ),
    ).toEqual([]);

    const outputTransactionFailureWorkflow = await runningAdWorkflow(
      fixture,
      "output_transaction_failure",
    );
    const outputTransactionWrittenPaths: string[] = [];
    const outputTransactionBlob = trackingGeneratedBlob(
      outputTransactionWrittenPaths,
    );
    const outputTransactionProvider = new AdImageProvider(
      "A distinct two-item ad direction before output commit failure",
      [-1, 0],
    );
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: outputTransactionFailureWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          outputTransactionFailureWorkflow.launchOutboxEventId,
        ),
        provider: outputTransactionProvider,
        blob: outputTransactionBlob,
      }),
    ).rejects.toThrow();
    const outputTransactionIntents = await db
      .select()
      .from(generationOutputFileWriteIntents)
      .where(
        eq(
          generationOutputFileWriteIntents.generationWorkflowId,
          outputTransactionFailureWorkflow.id,
        ),
      );
    expect(outputTransactionWrittenPaths).toHaveLength(2);
    expect(outputTransactionIntents).toHaveLength(2);
    expect(outputTransactionIntents.map((row) => row.pathname).sort()).toEqual(
      [...outputTransactionWrittenPaths].sort(),
    );
    expect(
      await db
        .select()
        .from(generationOutputs)
        .where(
          eq(
            generationOutputs.generationWorkflowId,
            outputTransactionFailureWorkflow.id,
          ),
        ),
    ).toEqual([]);

    const revokedDuringRunWorkflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "Recheck the source before every provider operation",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId: outboxEventIdSchema.parse(crypto.randomUUID()),
          status: "running",
          executionBindingKind: "owned",
          sdkRunId: "wrun_db_test_mid_run_reauthorization",
        })
        .returning(),
    );
    await db.insert(generationSources).values({
      generationWorkflowId: revokedDuringRunWorkflow.id,
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "exact",
      assetId: sourceAsset.id,
      assetChecksumSha256: sourceAsset.checksumSha256,
    });
    const revokedDuringRunProvider = new SuccessfulProvider();
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: revokedDuringRunWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          revokedDuringRunWorkflow.launchOutboxEventId,
        ),
        provider: revokedDuringRunProvider,
        maximumProviderOperations: 1,
      }),
    ).resolves.toEqual({ status: "continue" });
    await db
      .update(assets)
      .set({ deletedAt: NOW })
      .where(eq(assets.id, sourceAsset.id));
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: revokedDuringRunWorkflow.id,
        launchId: logicalWorkflowLaunchId(
          revokedDuringRunWorkflow.launchOutboxEventId,
        ),
        provider: revokedDuringRunProvider,
        maximumProviderOperations: 1,
      }),
    ).resolves.toEqual({
      status: "failed",
      failureCode: "source_reauthorization_failed",
    });
    expect(revokedDuringRunProvider.calls).toEqual([
      "generation_candidate_direction",
    ]);
    await applyGenerationLaunchEvent(db, {
      workflowId: revokedDuringRunWorkflow.id,
      event: {
        type: "fail-execution",
        sdkRunId: "wrun_db_test_mid_run_reauthorization",
      },
      failureCode: "source_reauthorization_failed",
      now: NOW,
    });
    expect(
      first(
        await db
          .select({
            status: generationWorkflows.status,
            failureCode: generationWorkflows.failureCode,
          })
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, revokedDuringRunWorkflow.id)),
      ),
    ).toEqual({
      status: "failed",
      failureCode: "source_reauthorization_failed",
    });
    expect(
      await db
        .select({
          status: generationAttempts.status,
          errorCode: generationAttempts.errorCode,
        })
        .from(generationAttempts)
        .where(
          eq(
            generationAttempts.generationWorkflowId,
            revokedDuringRunWorkflow.id,
          ),
        ),
    ).toEqual([
      {
        status: "failed",
        errorCode: "source_reauthorization_failed",
      },
    ]);

    const secondWorkflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "Reauthorization must fail closed",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId: outboxEventIdSchema.parse(crypto.randomUUID()),
          status: "running",
          executionBindingKind: "owned",
          sdkRunId: "wrun_db_test_reauthorization",
        })
        .returning(),
    );
    await db.insert(generationSources).values({
      generationWorkflowId: secondWorkflow.id,
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "exact",
      assetId: sourceAsset.id,
      assetChecksumSha256: sourceAsset.checksumSha256,
    });
    const unauthorizedProvider = new SuccessfulProvider();
    await expect(
      runGenerationKernel({
        ...input,
        workflowId: secondWorkflow.id,
        launchId: logicalWorkflowLaunchId(secondWorkflow.launchOutboxEventId),
        provider: unauthorizedProvider,
      }),
    ).resolves.toEqual({
      status: "failed",
      failureCode: "source_reauthorization_failed",
    });
    expect(unauthorizedProvider.calls).toEqual([]);

    await db
      .update(generationOutputs)
      .set({ deletedAt: NOW })
      .where(eq(generationOutputs.id, output.id));
    const deletedRead = await loadGenerationWorkflow(
      db,
      unusedBlob,
      fixture.auth,
      workflow.id,
      NOW,
    );
    expect(deletedRead.outputs).toEqual([]);
    expect(deletedRead.files).toEqual([]);

    await db
      .update(generationPolicies)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(generationPolicies.id, policy.id));
    await db
      .update(exactCopyCohorts)
      .set({ status: "superseded" })
      .where(eq(exactCopyCohorts.id, cohort.id));
    await db
      .update(promptTemplates)
      .set({ status: "retired", retiredAt: NOW })
      .where(inArray(promptTemplates.id, [template.id, adTemplate.id]));
    await db
      .update(modelRouteVersions)
      .set({ status: "retired", retiredAt: NOW })
      .where(
        inArray(modelRouteVersions.id, [
          textRouteVersion.id,
          embeddingRouteVersion.id,
          imageRouteVersion.id,
          judgeRouteVersion.id,
        ]),
      );

    await expect(runGenerationKernel(input)).resolves.toEqual(result);
    expect(provider.calls).toHaveLength(7);
  });

  it("reauthorizes temporary workflow inputs against their current expiry before every provider operation", async () => {
    const fixture = await baseFixture("source_expiry");
    const configuration = await activeAdvertorialKernelConfiguration(
      fixture,
      "source_expiry_prompt",
    );
    try {
      const workflow = first(
        await db
          .insert(generationWorkflows)
          .values({
            createdByUserId: fixture.user.id,
            deliverableKind: "advertorial",
            productId: fixture.productId,
            audienceId: fixture.audienceId,
            funnelId: fixture.funnelId,
            briefContext: {
              deliverableKind: "advertorial",
              angle: "Expiry must be rechecked before every provider operation",
              supportingClaims: [],
              restrictions: [],
            },
            launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
            status: "running",
            executionBindingKind: "owned",
            sdkRunId: `wrun_db_test_${randomUUID().replaceAll("-", "")}`,
          })
          .returning(),
      );
      const sourceExpiresAt = new Date(NOW.getTime() + 60_000);
      const sourceAsset = first(
        await db
          .insert(assets)
          .values({
            createdByUserId: fixture.user.id,
            purpose: "workflow_input",
            originalFilename: "db-test-expiring-source.png",
            contentType: "image/png",
            processingStatus: "ready",
            referenceStatus: "none",
            retentionClass: "temporary",
            expiresAt: sourceExpiresAt,
            checksumSha256: sha256ChecksumSchema.parse("56".repeat(32)),
            pixelWidth: 800,
            pixelHeight: 800,
          })
          .returning(),
      );
      await db.insert(assetDerivatives).values({
        assetId: sourceAsset.id,
        kind: "preview",
        pathname: derivativePathname(sourceAsset.id, "preview", "image/webp"),
        contentType: "image/webp",
        pixelWidth: 800,
        pixelHeight: 800,
        sizeInBytes: 4,
        checksumSha256: checksumOf(Uint8Array.from([5, 6, 7, 8])),
      });
      await db.insert(generationSources).values({
        generationWorkflowId: workflow.id,
        kind: "workflow_input",
        purpose: "product_visual",
        selectionMethod: "exact",
        assetId: sourceAsset.id,
        assetChecksumSha256: sourceAsset.checksumSha256,
      });

      let reauthorizationNow = NOW;
      const provider = new SuccessfulProvider(async (outputName) => {
        if (outputName === "generation_candidate_direction") {
          reauthorizationNow = sourceExpiresAt;
        }
      });
      const sourceBlob = {
        ...unusedBlob,
        async readBytes(
          _pathname: Parameters<BlobGateway["readBytes"]>[0],
          _maximumBytes: number,
          signal?: AbortSignal,
        ) {
          requireOperationSignal(signal);
          return Uint8Array.from([5, 6, 7, 8]);
        },
      } satisfies BlobGateway & GeneratedBlobGateway;

      await expect(
        runGenerationKernel({
          db,
          blob: sourceBlob,
          exactCopyKeys: { resolve: () => undefined },
          workflowId: workflow.id,
          launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
          now: NOW,
          operationBoundary: createGenerationOperationBoundary({
            now: () => reauthorizationNow,
          }),
          provider,
        }),
      ).resolves.toEqual({
        status: "failed",
        failureCode: "source_reauthorization_failed",
      });
      expect(provider.calls).toEqual(["generation_candidate_direction"]);
      expect(
        first(
          await db.select().from(assets).where(eq(assets.id, sourceAsset.id)),
        ),
      ).toMatchObject({
        processingStatus: "ready",
        deletedAt: null,
        expiresAt: sourceExpiresAt,
      });
    } finally {
      await retireAdvertorialKernelConfiguration(configuration);
    }
  });

  it("recovers an idempotent provider operation after its deadline aborts", async () => {
    const fixture = await baseFixture("provider_timeout_recovery");
    const configuration = await activeAdvertorialKernelConfiguration(
      fixture,
      "provider_timeout_recovery_prompt",
    );
    const cohort = await activeExactCopyCohort(fixture);
    try {
      const workflow = first(
        await db
          .insert(generationWorkflows)
          .values({
            createdByUserId: fixture.user.id,
            deliverableKind: "advertorial",
            productId: fixture.productId,
            audienceId: fixture.audienceId,
            funnelId: fixture.funnelId,
            briefContext: {
              deliverableKind: "advertorial",
              angle: "Recover one idempotent provider operation after timeout",
              supportingClaims: [],
              restrictions: [],
            },
            launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
            status: "running",
            executionBindingKind: "owned",
            sdkRunId: `wrun_db_test_${randomUUID().replaceAll("-", "")}`,
          })
          .returning(),
      );
      const retryProvider = new SuccessfulProvider(
        undefined,
        {
          deliverableKind: "advertorial",
          headline: "A deadline-safe barrier routine",
          sections: [{ body: "Unique governed timeout-recovery copy." }],
        },
        "A deadline-safe creative direction",
        [0, -1],
        `timeout_recovery_${randomUUID()}_`,
      );
      const timeoutProvider: OpenAIGenerationGateway = {
        async structured(call) {
          if (requireOperationSignal(call.signal).aborted) {
            throw new OpenAIGenerationError(
              "transient",
              "provider_unavailable",
              "Injected provider deadline.",
            );
          }
          return retryProvider.structured(call);
        },
        embedding: (call) => retryProvider.embedding(call),
        image: (call) => retryProvider.image(call),
      };
      const timedOut = new AbortController();
      timedOut.abort();
      const timedOutBoundary = {
        now: () => NOW,
        providerSignal: () => timedOut.signal,
        blobSignal: () => new AbortController().signal,
      } satisfies GenerationOperationBoundary;
      const input = {
        db,
        blob: unusedBlob,
        exactCopyKeys: {
          resolve: (version: string) =>
            version === V1
              ? Uint8Array.from({ length: 32 }, () => 9)
              : undefined,
        },
        workflowId: workflow.id,
        launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
        now: NOW,
      };

      await expect(
        runGenerationKernel({
          ...input,
          provider: timeoutProvider,
          operationBoundary: timedOutBoundary,
        }),
      ).rejects.toMatchObject({
        classification: "transient",
        code: "provider_unavailable",
      });
      expect(
        await db
          .select({ status: generationProviderOperations.status })
          .from(generationProviderOperations)
          .where(
            eq(generationProviderOperations.generationWorkflowId, workflow.id),
          ),
      ).toEqual([{ status: "pending" }]);

      await expect(
        runGenerationKernel({
          ...input,
          provider: retryProvider,
          operationBoundary: OPERATION_BOUNDARY,
        }),
      ).resolves.toEqual({
        status: "completed",
        outputId: expect.any(String),
      });
      const recoveredOperations = await db
        .select({ status: generationProviderOperations.status })
        .from(generationProviderOperations)
        .where(
          eq(generationProviderOperations.generationWorkflowId, workflow.id),
        );
      expect(recoveredOperations.length).toBeGreaterThan(1);
      expect(
        recoveredOperations.every((row) => row.status === "succeeded"),
      ).toBe(true);

      const exhaustedWorkflow = first(
        await db
          .insert(generationWorkflows)
          .values({
            createdByUserId: fixture.user.id,
            deliverableKind: "advertorial",
            productId: fixture.productId,
            audienceId: fixture.audienceId,
            funnelId: fixture.funnelId,
            briefContext: {
              deliverableKind: "advertorial",
              angle: "Reconcile a provider operation after retry exhaustion",
              supportingClaims: [],
              restrictions: [],
            },
            launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
            status: "running",
            executionBindingKind: "owned",
            sdkRunId: `wrun_db_test_${randomUUID().replaceAll("-", "")}`,
          })
          .returning(),
      );
      await expect(
        runGenerationKernel({
          ...input,
          workflowId: exhaustedWorkflow.id,
          launchId: logicalWorkflowLaunchId(
            exhaustedWorkflow.launchOutboxEventId,
          ),
          provider: timeoutProvider,
          operationBoundary: timedOutBoundary,
        }),
      ).rejects.toMatchObject({
        classification: "transient",
        code: "provider_unavailable",
      });
      if (exhaustedWorkflow.sdkRunId === null) {
        throw new Error("expected an owned retry-exhausted workflow");
      }
      await applyGenerationLaunchEvent(db, {
        workflowId: exhaustedWorkflow.id,
        event: {
          type: "fail-execution",
          sdkRunId: exhaustedWorkflow.sdkRunId,
        },
        failureCode: "generation_retry_exhausted",
        now: NOW,
      });
      expect(
        first(
          await db
            .select({
              status: generationWorkflows.status,
              failureCode: generationWorkflows.failureCode,
            })
            .from(generationWorkflows)
            .where(eq(generationWorkflows.id, exhaustedWorkflow.id)),
        ),
      ).toEqual({
        status: "failed",
        failureCode: "generation_retry_exhausted",
      });
      expect(
        await db
          .select({
            status: generationProviderOperations.status,
            lastErrorCode: generationProviderOperations.lastErrorCode,
          })
          .from(generationProviderOperations)
          .where(
            eq(
              generationProviderOperations.generationWorkflowId,
              exhaustedWorkflow.id,
            ),
          ),
      ).toEqual([
        {
          status: "failed",
          lastErrorCode: "generation_retry_exhausted",
        },
      ]);
    } finally {
      await db
        .update(exactCopyCohorts)
        .set({ status: "superseded" })
        .where(eq(exactCopyCohorts.id, cohort.id));
      await retireAdvertorialKernelConfiguration(configuration);
    }
  });

  it("supplies committed image evidence and withholds visually noncompliant ads", async () => {
    const fixture = await baseFixture("visual_rejection");
    const policy = await activePolicy(
      fixture,
      policyConfig({ attemptBudget: 1 }),
    );
    const template = first(
      await db
        .insert(promptTemplates)
        .values({
          deliverableKind: "tof_ad",
          name: reserved("visual_rejection_prompt"),
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(promptVersions).values({
      promptTemplateId: template.id,
      versionLabel: V1,
      content: "Write two governed TOF ad concepts and image directions.",
      status: "active",
      createdByUserId: fixture.user.id,
    });
    const routeVersions = await Promise.all([
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("text_default"),
        "text-test",
      ),
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("embedding"),
        "embedding-test",
      ),
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("image_generation"),
        "image-test",
      ),
    ]);
    const cohort = await activeExactCopyCohort(fixture);
    const workflow = await runningAdWorkflow(fixture, "visual_rejection");
    const source = await attachApprovedImageSource(
      fixture,
      workflow,
      "visual-source",
    );
    const visualWrittenPaths: string[] = [];
    const visualGrantedPaths: string[] = [];
    const visualBlob = storedGeneratedBlob(
      visualWrittenPaths,
      visualGrantedPaths,
      new Map([[source.pathname, source.bytes]]),
    );
    const visualProvider = new VisualRejectingAdProvider(
      "A visually noncompliant two-item ad direction",
      [0, -1],
    );

    let result;
    do {
      const callsBefore = visualProvider.calls.length;
      result = await runGenerationKernel({
        db,
        blob: visualBlob,
        exactCopyKeys: {
          resolve: (version: string) =>
            version === V1
              ? Uint8Array.from({ length: 32 }, () => 9)
              : undefined,
        },
        workflowId: workflow.id,
        launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        maximumProviderOperations: 1,
        provider: visualProvider,
      });
      expect(visualProvider.calls.length - callsBefore).toBeLessThanOrEqual(1);
    } while (result.status === "continue");

    expect(result).toEqual({
      status: "failed",
      failureCode: "no_acceptable_candidate",
    });
    expect(visualWrittenPaths).toHaveLength(2);
    expect(
      visualProvider.evaluatedImages.map((image) => [...image.bytes]),
    ).toEqual([[1, 2, 3, 4], [2, 2, 3, 4], [...source.bytes]]);
    expect(visualProvider.imageRequests).toHaveLength(2);
    expect(visualProvider.imageRequests[0]).toMatchObject({
      untrustedReference: {
        contract: "generation_image_evidence_v1",
        request: {
          product: { id: fixture.productId },
          briefContext: {
            requiredBadges: ["Dermatologist reviewed"],
            requiredClaims: ["Supports the skin barrier"],
            prohibitedClaims: ["Cures eczema"],
            textOverlayRequirements:
              "Show the required badge and only the approved claim.",
          },
          sources: [{ assetId: source.assetId, purpose: "product_visual" }],
        },
        generatedItem: {
          itemIndex: 0,
          content: {
            copy: { headline: "A calm first hook" },
            imageDirection: "First governed image direction",
          },
          requestedPlacement: { name: "Feed A" },
        },
        sourceImageAttachments: [{ attachmentIndex: 0, sourceIndex: 0 }],
      },
      untrustedImages: [{ contentType: "image/webp", bytes: source.bytes }],
    });
    expect(visualProvider.evaluationReference).toMatchObject({
      contract: "generation_evaluation_evidence_v1",
      request: {
        product: { id: fixture.productId },
        briefContext: {
          requiredBadges: ["Dermatologist reviewed"],
          requiredClaims: ["Supports the skin barrier"],
          prohibitedClaims: ["Cures eczema"],
        },
        sources: [{ assetId: source.assetId, purpose: "product_visual" }],
      },
      attachments: {
        generatedImages: [
          { attachmentIndex: 0, itemIndex: 0 },
          { attachmentIndex: 1, itemIndex: 1 },
        ],
        sourceImages: [{ attachmentIndex: 2, sourceIndex: 0 }],
      },
    });
    const [attemptRows, outputRows, fileRows] = await Promise.all([
      db
        .select()
        .from(generationAttempts)
        .where(eq(generationAttempts.generationWorkflowId, workflow.id)),
      db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.generationWorkflowId, workflow.id)),
      db
        .select()
        .from(generationOutputFiles)
        .where(eq(generationOutputFiles.generationWorkflowId, workflow.id)),
    ]);
    expect(attemptRows).toHaveLength(1);
    expect(attemptRows[0]).toMatchObject({
      status: "rejected",
      evaluation: {
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        claimsCompliancePassed: false,
      },
    });
    expect(outputRows).toHaveLength(1);
    expect(fileRows.map((row) => row.pathname).sort()).toEqual(
      [...visualWrittenPaths].sort(),
    );
    expect(
      visualProvider.calls.filter((call) => call.startsWith("embedding:")),
    ).toHaveLength(1);
    if (workflow.sdkRunId === null || result.failureCode === undefined) {
      throw new Error("expected owned failed visual workflow");
    }
    await applyGenerationLaunchEvent(db, {
      workflowId: workflow.id,
      event: { type: "fail-execution", sdkRunId: workflow.sdkRunId },
      failureCode: result.failureCode,
      now: NOW,
    });
    const rejectedRead = await loadGenerationWorkflow(
      db,
      visualBlob,
      fixture.auth,
      workflow.id,
      NOW,
    );
    expect(rejectedRead.outputs).toEqual([]);
    expect(rejectedRead.files).toEqual([]);
    expect(visualGrantedPaths).toEqual([]);

    await db
      .update(generationPolicies)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(generationPolicies.id, policy.id));
    await db
      .update(exactCopyCohorts)
      .set({ status: "superseded" })
      .where(eq(exactCopyCohorts.id, cohort.id));
    await db
      .update(promptTemplates)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(promptTemplates.id, template.id));
    await db
      .update(modelRouteVersions)
      .set({ status: "retired", retiredAt: NOW })
      .where(
        inArray(
          modelRouteVersions.id,
          routeVersions.map((row) => row.id),
        ),
      );
  });

  it("rejects near-duplicate generated visuals after copy changes", async () => {
    const fixture = await baseFixture("visual_novelty");
    const judgeModelRouteKey = modelRouteKeySchema.parse(
      `db_test_visual_judge_${randomUUID().replaceAll("-", "")}`,
    );
    const policy = await activePolicy(
      fixture,
      policyConfig({ attemptBudget: 2, judgeModelRouteKey }),
    );
    const template = first(
      await db
        .insert(promptTemplates)
        .values({
          deliverableKind: "tof_ad",
          name: reserved("visual_novelty_prompt"),
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(promptVersions).values({
      promptTemplateId: template.id,
      versionLabel: V1,
      content: "Write visually novel governed TOF ads.",
      status: "active",
      createdByUserId: fixture.user.id,
    });
    const routeVersions = await Promise.all([
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("text_default"),
        "text-test",
      ),
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("embedding"),
        "embedding-test",
      ),
      activeRoute(
        fixture,
        modelRouteKeySchema.parse("image_generation"),
        "image-test",
      ),
      activeRoute(fixture, judgeModelRouteKey, "judge-test"),
    ]);
    const cohort = await activeExactCopyCohort(fixture);
    const workflow = await runningAdWorkflow(fixture, "visual_novelty");
    const writtenPaths: string[] = [];
    const provider = new RepeatedVisualAdProvider(
      "unused overridden direction",
      [1, 0],
    );

    try {
      const result = await runGenerationKernel({
        db,
        blob: storedGeneratedBlob(writtenPaths, []),
        exactCopyKeys: {
          resolve: (version: string) =>
            version === V1
              ? Uint8Array.from({ length: 32 }, () => 9)
              : undefined,
        },
        workflowId: workflow.id,
        launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider,
      });

      expect(result).toEqual({
        status: "failed",
        failureCode: "no_acceptable_candidate",
      });
      expect(writtenPaths).toHaveLength(4);
      expect(provider.visualRepresentationImages).toEqual([
        [
          [1, 2, 3, 4],
          [2, 2, 3, 4],
        ],
        [
          [3, 2, 3, 4],
          [4, 2, 3, 4],
        ],
      ]);
      expect(provider.outputJudgeImages).toEqual(
        provider.visualRepresentationImages,
      );
      expect(provider.embeddingValues).toHaveLength(4);
      const embeddingMaterialSchema = z
        .object({
          content: generationOutputContentSchema,
          visualRepresentation: generationVisualNoveltyRepresentationSchema,
        })
        .strict();
      const firstOutputEmbedding: unknown = JSON.parse(
        provider.embeddingValues[1] ?? "null",
      );
      const secondOutputEmbedding: unknown = JSON.parse(
        provider.embeddingValues[3] ?? "null",
      );
      const firstMaterial = embeddingMaterialSchema.parse(firstOutputEmbedding);
      const secondMaterial = embeddingMaterialSchema.parse(
        secondOutputEmbedding,
      );
      if (
        firstMaterial.content.deliverableKind !== "tof_ad" ||
        secondMaterial.content.deliverableKind !== "tof_ad"
      ) {
        throw new Error("expected TOF novelty material");
      }
      expect(firstMaterial.content.items[0]?.copy?.headline).toBe(
        "First hook 1",
      );
      expect(secondMaterial.content.items[0]?.copy?.headline).toBe(
        "First hook 2",
      );
      expect(firstMaterial.visualRepresentation).toEqual(
        repeatedVisualRepresentation(),
      );
      expect(secondMaterial.visualRepresentation).toEqual(
        repeatedVisualRepresentation(),
      );

      const [attemptRows, decisionRows] = await Promise.all([
        db
          .select()
          .from(generationAttempts)
          .where(eq(generationAttempts.generationWorkflowId, workflow.id)),
        db
          .select()
          .from(generationNoveltyDecisions)
          .where(
            eq(generationNoveltyDecisions.generationWorkflowId, workflow.id),
          ),
      ]);
      expect(attemptRows.map((row) => row.status)).toEqual([
        "rejected",
        "rejected",
      ]);
      const outputDecisions = decisionRows.filter(
        (row) => row.stage === "output",
      );
      expect(outputDecisions).toHaveLength(2);
      expect(
        outputDecisions.some((row) => row.evidence.nearestMatches.length === 1),
      ).toBe(true);
    } finally {
      await db
        .update(generationPolicies)
        .set({ status: "retired", retiredAt: NOW })
        .where(eq(generationPolicies.id, policy.id));
      await db
        .update(exactCopyCohorts)
        .set({ status: "superseded" })
        .where(eq(exactCopyCohorts.id, cohort.id));
      await db
        .update(promptTemplates)
        .set({ status: "retired", retiredAt: NOW })
        .where(eq(promptTemplates.id, template.id));
      await db
        .update(modelRouteVersions)
        .set({ status: "retired", retiredAt: NOW })
        .where(
          inArray(
            modelRouteVersions.id,
            routeVersions.map((row) => row.id),
          ),
        );
    }
  });

  it("commits request, source, audit, and launch atomically and scopes an upload once", async () => {
    const fixture = await baseFixture("request");
    const policy = await activePolicy(fixture);
    const upload = first(
      await db
        .insert(assets)
        .values({
          createdByUserId: fixture.user.id,
          purpose: "workflow_input",
          originalFilename: "db-test-input.png",
          contentType: "image/png",
          processingStatus: "ready",
          checksumSha256: sha256ChecksumSchema.parse("ab".repeat(32)),
        })
        .returning(),
    );
    const uploadPathname = quarantinePathname(upload.id, "image/png");
    await db.insert(blobUploadIntents).values({
      actorUserId: fixture.user.id,
      assetId: upload.id,
      pathname: uploadPathname,
      contentType: "image/png",
      maximumSizeInBytes: 1_000_000,
      uploadedAt: NOW,
      blobSize: 123_456,
      etag: reserved("etag"),
      expiresAt: new Date(NOW.getTime() + 60_000),
    });
    const request = {
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: {
        deliverableKind: "advertorial" as const,
        angle: "The barrier story",
        supportingClaims: [],
        restrictions: [],
      },
      sources: [
        {
          kind: "workflow_input" as const,
          assetId: upload.id,
          purpose: "product_visual" as const,
        },
        {
          kind: "pasted_text" as const,
          text: "A bounded benchmark excerpt.",
          purpose: "benchmark_reference" as const,
        },
      ],
    };

    const committed = await commitGenerationRequest(
      db,
      fixture.auth,
      request,
      NOW,
    );
    const [
      workflowRows,
      sourceRows,
      launchRows,
      requestedAuditRows,
      uploadRows,
      uploadIntentRows,
    ] = await Promise.all([
      db
        .select()
        .from(generationWorkflows)
        .where(eq(generationWorkflows.id, committed.workflowId)),
      db
        .select()
        .from(generationSources)
        .where(
          eq(generationSources.generationWorkflowId, committed.workflowId),
        ),
      db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.id, committed.launchOutboxEventId)),
      db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.targetId, committed.workflowId)),
      db.select().from(assets).where(eq(assets.id, upload.id)),
      db
        .select()
        .from(blobUploadIntents)
        .where(eq(blobUploadIntents.assetId, upload.id)),
    ]);
    expect(workflowRows).toHaveLength(1);
    expect(sourceRows).toHaveLength(2);
    expect(launchRows[0]?.payload).toEqual({
      workflowId: committed.workflowId,
      continuation: {
        clerkUserId: fixture.auth.clerkUserId,
        clerkSessionId: fixture.auth.clerkSessionId,
      },
    });
    expect(requestedAuditRows.map((row) => row.action)).toContain(
      "generation.workflow.requested",
    );
    expect(uploadRows[0]?.expiresAt?.toISOString()).toBe(
      "2026-09-30T20:00:00.000Z",
    );
    expect(uploadIntentRows[0]?.expiresAt.toISOString()).toBe(
      "2026-09-30T20:00:00.000Z",
    );
    const [workspace, workflowRead] = await Promise.all([
      loadGenerationWorkspace(db, fixture.auth),
      loadGenerationWorkflow(
        db,
        unusedBlob,
        fixture.auth,
        committed.workflowId,
        NOW,
      ),
    ]);
    expect(workspace.recentWorkflows.map((row) => row.id)).toContain(
      committed.workflowId,
    );
    expect(workflowRead.sources).toHaveLength(2);
    expect(workflowRead.files).toEqual([]);

    const before = first(
      await db
        .select({ value: count() })
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, GENERATION_RUN_REQUESTED_EVENT_TYPE)),
    ).value;
    expect(
      await responseStatus(
        commitGenerationRequest(db, fixture.auth, request, NOW),
      ),
    ).toBe(409);
    const claimedUpload = first(
      await db
        .insert(assets)
        .values({
          createdByUserId: fixture.user.id,
          purpose: "workflow_input",
          originalFilename: "db-test-claimed-input.png",
          contentType: "image/png",
          processingStatus: "ready",
          checksumSha256: sha256ChecksumSchema.parse("ef".repeat(32)),
        })
        .returning(),
    );
    const expirationClaimId = uploadExpirationClaimIdSchema.parse(randomUUID());
    await db.insert(blobUploadIntents).values({
      actorUserId: fixture.user.id,
      assetId: claimedUpload.id,
      pathname: quarantinePathname(claimedUpload.id, "image/png"),
      contentType: "image/png",
      maximumSizeInBytes: 1_000_000,
      uploadedAt: NOW,
      blobSize: 123_456,
      etag: reserved("claimed_etag"),
      expiresAt: NOW,
      expirationClaimId,
      expirationClaimedAt: NOW,
    });
    expect(
      await responseStatus(
        commitGenerationRequest(
          db,
          fixture.auth,
          {
            ...request,
            sources: [
              {
                kind: "workflow_input",
                assetId: claimedUpload.id,
                purpose: "product_visual",
              },
            ],
          },
          NOW,
        ),
      ),
    ).toBe(409);
    const after = first(
      await db
        .select({ value: count() })
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, GENERATION_RUN_REQUESTED_EVENT_TYPE)),
    ).value;
    expect(after).toBe(before);

    await db
      .update(generationPolicies)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(generationPolicies.id, policy.id));
  });

  it("serializes concurrent submissions at the configured per-user budget", async () => {
    const fixture = await baseFixture("budget");
    const policy = await activePolicy(
      fixture,
      policyConfig({ concurrent: 1, daily: 20 }),
    );
    const request = {
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: {
        deliverableKind: "advertorial" as const,
        angle: "One request may own the available slot",
        supportingClaims: [],
        restrictions: [],
      },
      sources: [],
    };

    const outcomes = await Promise.allSettled([
      commitGenerationRequest(db, fixture.auth, request, NOW),
      commitGenerationRequest(db, fixture.auth, request, NOW),
    ]);

    expect(
      outcomes.filter((outcome) => outcome.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({ status: 429 }),
    });
    const workflowCount = first(
      await db
        .select({ value: count() })
        .from(generationWorkflows)
        .where(eq(generationWorkflows.createdByUserId, fixture.user.id)),
    ).value;
    expect(workflowCount).toBe(1);

    await db
      .update(generationPolicies)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(generationPolicies.id, policy.id));
  });

  it("fails closed when legacy active rules exceed the runtime authority budget", async () => {
    const fixture = await baseFixture("legacy_rule_budget");
    const policy = await activePolicy(
      fixture,
      policyConfig({ attemptBudget: 1 }),
    );
    const workflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "Reject unbounded legacy authority before provider work.",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId: outboxEventIdSchema.parse(crypto.randomUUID()),
          status: "running",
          executionBindingKind: "owned",
          sdkRunId: "wrun_db_test_legacy_rule_budget",
        })
        .returning(),
    );
    const provider = new SuccessfulProvider();
    try {
      await db.insert(claimRules).values(
        Array.from({ length: 7 }, (_, index) => ({
          productId: fixture.productId,
          kind: "required" as const,
          claimText: `${String(index)}${"x".repeat(4_999)}`,
          createdByUserId: fixture.user.id,
        })),
      );

      await expect(
        runGenerationKernel({
          db,
          blob: unusedBlob,
          exactCopyKeys: { resolve: () => undefined },
          workflowId: workflow.id,
          launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
          now: NOW,
          operationBoundary: OPERATION_BOUNDARY,
          provider,
        }),
      ).resolves.toEqual({
        status: "failed",
        failureCode: "generation_rule_authority_budget_exceeded",
      });
      expect(provider.calls).toEqual([]);
    } finally {
      await Promise.all([
        db
          .update(claimRules)
          .set({ status: "retired", retiredAt: NOW })
          .where(
            and(
              eq(claimRules.productId, fixture.productId),
              eq(claimRules.status, "active"),
            ),
          ),
        db
          .update(generationPolicies)
          .set({ status: "retired", retiredAt: NOW })
          .where(eq(generationPolicies.id, policy.id)),
      ]);
    }
  });

  it("persists lifecycle CAS and exact provider-operation replay provenance", async () => {
    const fixture = await baseFixture("lifecycle");
    const routeVersion = await activeRoute(
      fixture,
      modelRouteKeySchema.parse(
        `db_test_route_${randomUUID().replaceAll("-", "")}`,
      ),
      "text-test",
    );
    const workflow = first(
      await db
        .insert(generationWorkflows)
        .values({
          createdByUserId: fixture.user.id,
          deliverableKind: "advertorial",
          productId: fixture.productId,
          audienceId: fixture.audienceId,
          funnelId: fixture.funnelId,
          briefContext: {
            deliverableKind: "advertorial",
            angle: "Lifecycle evidence",
            supportingClaims: [],
            restrictions: [],
          },
          launchOutboxEventId: outboxEventIdSchema.parse(crypto.randomUUID()),
        })
        .returning(),
    );
    await applyGenerationLaunchEvent(db, {
      workflowId: workflow.id,
      event: { type: "acknowledge-sdk-start", sdkRunId: "wrun_db_test" },
      now: NOW,
    });
    await applyGenerationLaunchEvent(db, {
      workflowId: workflow.id,
      event: { type: "claim-execution", sdkRunId: "wrun_db_test" },
      now: NOW,
    });
    const identity = {
      workflowId: workflow.id,
      attemptId: null,
      operationId: workflowStepOperationId({
        launchId: logicalWorkflowLaunchId(workflow.launchOutboxEventId),
        stepName: "provider",
      }),
      kind: "text_generation" as const,
      modelRouteVersionId: routeVersion.id,
      executionAuthorityHash: sha256ChecksumSchema.parse("ef".repeat(32)),
    };
    await beginProviderOperation(db, identity);
    await beginProviderOperation(db, identity);
    await completeProviderOperation(db, {
      ...identity,
      providerResponseId: "resp_db_test",
      usage: USAGE,
      result: { kind: "structured", value: { copy: "persisted" } },
    });
    await expect(beginProviderOperation(db, identity)).resolves.toEqual({
      status: "succeeded",
      providerResponseId: "resp_db_test",
      usage: USAGE,
      result: { kind: "structured", value: { copy: "persisted" } },
    });
    await completeProviderOperation(db, {
      ...identity,
      providerResponseId: "resp_db_test",
      usage: USAGE,
      result: { kind: "structured", value: { copy: "persisted" } },
    });
    await expect(
      completeProviderOperation(db, {
        ...identity,
        providerResponseId: "resp_conflict",
        usage: USAGE,
        result: { kind: "structured", value: { copy: "persisted" } },
      }),
    ).rejects.toBeInstanceOf(ProviderOperationConflictError);
    await expect(
      beginProviderOperation(db, {
        ...identity,
        executionAuthorityHash: sha256ChecksumSchema.parse("01".repeat(32)),
      }),
    ).rejects.toBeInstanceOf(ProviderOperationConflictError);
    await applyGenerationLaunchEvent(db, {
      workflowId: workflow.id,
      event: { type: "complete-successfully", sdkRunId: "wrun_db_test" },
      now: NOW,
    });
    const completed = first(
      await db
        .select()
        .from(generationWorkflows)
        .where(eq(generationWorkflows.id, workflow.id)),
    );
    expect(completed.status).toBe("completed");
    expect(completed.terminalAt).toEqual(NOW);
    const actions = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(eq(auditEvents.targetId, workflow.id));
    expect(actions.map((row) => row.action)).toEqual([
      "generation.workflow.queued",
      "generation.workflow.running",
      "generation.workflow.completed",
    ]);
  });
});
