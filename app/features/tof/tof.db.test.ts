import { createHash, randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import { parseAdBriefForm } from "~/features/ad-deliverables/ad-brief-form";
import {
  loadAdRetrySnapshot,
  retryAdGeneration,
} from "~/features/ad-deliverables/ad-retry.server";
import { loadAdWorkspace } from "~/features/ad-deliverables/ad-workspace.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  assetDerivatives,
  assets,
  auditEvents,
  audiences,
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
import { runGenerationKernel } from "~/lib/generation/kernel.server";
import { applyGenerationLaunchEvent } from "~/lib/generation/lifecycle.server";
import { createGenerationOperationBoundary } from "~/lib/generation/operation-boundary.server";
import { commitGenerationRequest } from "~/lib/generation/request.server";
import { loadGenerationWorkflow } from "~/lib/generation/workspace.server";
import {
  OpenAIGenerationError,
  type OpenAIGenerationGateway,
} from "~/lib/openai/openai-generation.server";
import { derivativePathname } from "~/lib/storage/storage-paths";
import type {
  BlobGateway,
  GeneratedBlobGateway,
} from "~/lib/storage/storage.types";
import { logicalWorkflowLaunchId } from "~/lib/workflows/workflow-identity";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  generationRequestSubmissionSchema,
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  type GenerationEvaluation,
  type GenerationUsage,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
  modelRouteKeySchema,
  type GenerationPolicyConfig,
  type ModelRouteKey,
  type ModelRouteParameters,
} from "~/schemas/generation-config";
import { outboxEventIdSchema } from "~/schemas/outbox";

import { TOF_AD_PROMPT_POLICY } from "./tof-prompt-policy";

const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const V1 = configVersionLabelSchema.parse("v1");
const NOW = new Date("2026-09-01T20:00:00.000Z");
const EXPIRES_AT = new Date("2026-10-01T20:00:00.000Z");
const OPERATION_BOUNDARY = createGenerationOperationBoundary({
  now: () => NOW,
});
const USAGE: GenerationUsage = {
  inputTokens: 5,
  outputTokens: 7,
  totalTokens: 12,
};
const PASSING_EVALUATION: GenerationEvaluation = {
  qualityScore: 0.9,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};
const BRAND_UNSAFE_EVALUATION: GenerationEvaluation = {
  ...PASSING_EVALUATION,
  qualityScore: 0.8,
  brandSafetyPassed: false,
  brandSafetyFindings: ["The rendered overlay misspells the product name."],
};
const PREVIEW_BYTES = Uint8Array.from([1, 2, 3]);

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
      scopes: ["creator"],
      clerkUserId,
      clerkSessionId: reserved("session"),
    },
    productId: product.id,
    audienceId: audience.id,
    funnelId: funnel.id,
  };
}

function policyConfig(attemptBudget: number): GenerationPolicyConfig {
  return generationPolicyConfigSchema.parse({
    attemptBudget,
    novelty: {
      embeddingSpace: {
        model: "embedding-test",
        dimensions: 2,
        distanceFunction: "cosine",
        fingerprintSchemaVersion: V1,
      },
      semanticDistanceThreshold: 0.2,
      comparisonFeatures: ["angle", "hook"],
    },
    quality: { minimumQualityScore: 0.7 },
    retention: {
      outputRetentionDays: 30,
      fingerprintRetentionDays: 180,
      exactCopyProtectionDays: 365,
    },
    budgets: { perUserConcurrentWorkflows: 5, perUserDailyWorkflows: 20 },
    quantity: { maximumItemsPerRequest: 10 },
  });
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

interface TofConfiguration {
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly template: typeof promptTemplates.$inferSelect;
  readonly promptVersion: typeof promptVersions.$inferSelect;
  readonly textRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly embeddingRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly imageRouteVersion: typeof modelRouteVersions.$inferSelect;
}

/** Provision the governed records the kernel resolves, from the feature's own
 * versioned prompt policy — the same content an admin provisions through the
 * configuration surface — plus the image lane TOF/BOF require. */
async function activeTofConfiguration(
  fixture: BaseFixture,
  attemptBudget: number,
): Promise<TofConfiguration> {
  const policy = first(
    await db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        config: policyConfig(attemptBudget),
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const template = first(
    await db
      .insert(promptTemplates)
      .values({
        deliverableKind: TOF_AD_PROMPT_POLICY.deliverableKind,
        name: reserved("tof_prompt"),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const promptVersion = first(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: TOF_AD_PROMPT_POLICY.versionLabel,
        content: TOF_AD_PROMPT_POLICY.content,
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const [textRouteVersion, embeddingRouteVersion, imageRouteVersion] =
    await Promise.all([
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
  await ensureCurrentExactCopyCohort(fixture);
  return {
    policy,
    template,
    promptVersion,
    textRouteVersion,
    embeddingRouteVersion,
    imageRouteVersion,
  };
}

async function retireTofConfiguration(
  configuration: TofConfiguration,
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
    .update(promptVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(promptVersions.id, configuration.promptVersion.id));
  for (const version of [
    configuration.textRouteVersion,
    configuration.embeddingRouteVersion,
    configuration.imageRouteVersion,
  ]) {
    await db
      .update(modelRouteVersions)
      .set({ status: "retired", retiredAt: NOW })
      .where(eq(modelRouteVersions.id, version.id));
  }
}

async function ensureCurrentExactCopyCohort(
  fixture: BaseFixture,
): Promise<void> {
  const existing = await db
    .select()
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"))
    .limit(1);
  if (existing[0] !== undefined) return;
  await db.insert(exactCopyCohorts).values({
    canonicalizerVersion: V1,
    hashAlgorithmVersion: V1,
    keyVersion: V1,
    status: "current",
    createdByUserId: fixture.user.id,
  });
}

async function approvedLibraryAsset(
  fixture: BaseFixture,
  label: string,
): Promise<typeof assets.$inferSelect> {
  const asset = first(
    await db
      .insert(assets)
      .values({
        createdByUserId: fixture.user.id,
        purpose: "library_reference",
        originalFilename: `${reserved(label)}.png`,
        contentType: "image/png",
        processingStatus: "ready",
        referenceStatus: "approved",
        retentionClass: "permanent",
        checksumSha256: sha256ChecksumSchema.parse("12".repeat(32)),
        pixelWidth: 1200,
        pixelHeight: 1200,
        approvedAt: NOW,
        approvedByUserId: fixture.user.id,
      })
      .returning(),
  );
  await db.insert(assetDerivatives).values({
    assetId: asset.id,
    kind: "preview",
    pathname: derivativePathname(asset.id, "preview", "image/webp"),
    contentType: "image/webp",
    pixelWidth: 1200,
    pixelHeight: 1200,
    sizeInBytes: PREVIEW_BYTES.byteLength,
    checksumSha256: checksumOf(PREVIEW_BYTES),
  });
  return asset;
}

function requireOperationSignal(signal: AbortSignal | undefined): AbortSignal {
  if (signal === undefined) {
    throw new Error("generation external operation requires a deadline signal");
  }
  return signal;
}

interface RecordingBlob extends BlobGateway, GeneratedBlobGateway {
  readonly bytesByPathname: Map<string, Uint8Array>;
  readonly writtenPaths: string[];
  readonly grantedPaths: string[];
}

/** A private store fake that serves the approved preview, keeps every
 * generated write, refuses to overwrite one, and records the exact-path read
 * grants the read model mints. */
function recordingBlob(): RecordingBlob {
  const bytesByPathname = new Map<string, Uint8Array>();
  const writtenPaths: string[] = [];
  const grantedPaths: string[] = [];
  return {
    bytesByPathname,
    writtenPaths,
    grantedPaths,
    async issueUploadToken() {
      throw new Error("TOF DB test did not expect an upload token");
    },
    async createReadGrant(pathname, validUntil = NOW.getTime() + 60_000) {
      grantedPaths.push(pathname);
      return { url: `https://blob.example.test/${pathname}`, validUntil };
    },
    async head() {
      throw new Error("TOF DB test did not expect Blob metadata");
    },
    async headIfExists(_pathname, signal) {
      requireOperationSignal(signal);
      return null;
    },
    async delete() {},
    async readBytes(pathname, _maximumBytes, signal) {
      requireOperationSignal(signal);
      if (pathname.startsWith("previews/")) return PREVIEW_BYTES;
      const bytes = bytesByPathname.get(pathname);
      if (bytes === undefined) {
        throw new Error(`no generated bytes were written at ${pathname}`);
      }
      return bytes;
    },
    async writeBytes() {},
    async writeGeneratedBytes(write, signal) {
      requireOperationSignal(signal);
      if (bytesByPathname.has(write.pathname)) {
        throw new Error(
          `generated output ${write.pathname} must never be overwritten`,
        );
      }
      bytesByPathname.set(write.pathname, Uint8Array.from(write.bytes));
      writtenPaths.push(write.pathname);
    },
  };
}

const exactCopyKeys = {
  resolve: (version: string) =>
    version === V1 ? Uint8Array.from({ length: 32 }, () => 9) : undefined,
};

interface ScriptedDirection {
  readonly summary: string;
  readonly embedding: readonly number[];
}

interface ScriptedOutput {
  /** Text the output content carries, so its embedding can be found by it. */
  readonly marker: string;
  readonly content: unknown;
  readonly embedding: readonly number[];
}

type ScriptedImage =
  | { readonly pixelWidth: number; readonly pixelHeight: number }
  | { readonly failure: OpenAIGenerationError };

const visualEvidenceSchema = z
  .object({
    generatedImages: z.array(
      z
        .object({
          attachmentIndex: z.int().nonnegative(),
          itemIndex: z.int().nonnegative().nullable(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/** Bounded visual observations that echo exactly the rasters the kernel attached. */
function visualRepresentationFor(reference: unknown): unknown {
  const evidence = visualEvidenceSchema.parse(reference);
  return {
    images: evidence.generatedImages.map((file) => ({
      attachmentIndex: file.attachmentIndex,
      itemIndex: file.itemIndex,
      summary: `Generated raster ${String(file.attachmentIndex)} observation.`,
      visibleText: ["Dermatologist reviewed"],
      subjects: ["Product package"],
      productDepictions: ["Front-facing package"],
      composition: "Centered package with copy space.",
      colors: ["White", "Blue"],
      styles: ["Clean studio photograph"],
    })),
  };
}

/** A copy-and-image provider whose per-attempt behavior the test scripts, and
 * which records every request so placement and evidence facts can be asserted. */
class ScriptedAdProvider implements OpenAIGenerationGateway {
  readonly structuredRequests: Array<{
    readonly outputName: string;
    readonly reference: unknown;
    readonly imageCount: number;
  }> = [];
  readonly imageRequests: Array<
    Parameters<OpenAIGenerationGateway["image"]>[0]
  > = [];
  private directionIndex = 0;
  private outputIndex = 0;
  private evaluationIndex = 0;
  private imageIndex = 0;

  constructor(
    private readonly script: {
      readonly directions: readonly ScriptedDirection[];
      readonly outputs: readonly ScriptedOutput[];
      readonly evaluations: readonly GenerationEvaluation[];
      readonly images: readonly ScriptedImage[];
    },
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
    this.structuredRequests.push({
      outputName: input.outputName,
      reference: input.untrustedReference,
      imageCount: input.untrustedImages?.length ?? 0,
    });
    let raw: unknown;
    if (input.outputName === "generation_candidate_direction") {
      const direction = this.script.directions[this.directionIndex];
      this.directionIndex += 1;
      if (direction === undefined) throw new Error("unscripted direction");
      raw = { summary: direction.summary, keyElements: ["product"] };
    } else if (input.outputName === "generation_output") {
      const output = this.script.outputs[this.outputIndex];
      this.outputIndex += 1;
      if (output === undefined) throw new Error("unscripted output");
      raw = output.content;
    } else if (input.outputName === "generation_evaluation") {
      raw = this.script.evaluations[this.evaluationIndex];
      this.evaluationIndex += 1;
      if (raw === undefined) throw new Error("unscripted evaluation");
    } else if (
      input.outputName === "generation_visual_novelty_representation"
    ) {
      raw = visualRepresentationFor(input.untrustedReference);
    } else {
      throw new Error(`unscripted structured call: ${input.outputName}`);
    }
    return {
      // The ledger holds provider response identities globally unique, so the
      // fake derives them from the app-owned operation identity.
      responseId: `resp_${input.outputName}_${input.operationId}`,
      value: input.outputSchema.parse(raw),
      usage: USAGE,
    };
  }

  async embedding(input: {
    readonly operationId: string;
    readonly model: string;
    readonly dimensions: number;
    readonly value: string;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly embedding: readonly number[];
    readonly usage: GenerationUsage;
  }> {
    requireOperationSignal(input.signal);
    const direction = this.script.directions.find((one) =>
      input.value.includes(one.summary),
    );
    const output = this.script.outputs.find((one) =>
      input.value.includes(one.marker),
    );
    return {
      responseId: `embedding:${input.operationId}`,
      embedding: direction?.embedding ?? output?.embedding ?? [1, 0],
      usage: USAGE,
    };
  }

  async image(
    input: Parameters<OpenAIGenerationGateway["image"]>[0],
  ): Promise<Awaited<ReturnType<OpenAIGenerationGateway["image"]>>> {
    requireOperationSignal(input.signal);
    this.imageRequests.push(input);
    const scripted = this.script.images[this.imageIndex];
    this.imageIndex += 1;
    if (scripted === undefined) throw new Error("unscripted image call");
    if ("failure" in scripted) throw scripted.failure;
    return {
      responseId: `resp_image_${input.operationId}`,
      bytes: Uint8Array.from([this.imageIndex, 7, 7, 7]),
      contentType: "image/png",
      pixelWidth: scripted.pixelWidth,
      pixelHeight: scripted.pixelHeight,
      usage: { ...USAGE, imageCount: 1 },
    };
  }
}

const PLACEMENTS = [
  {
    name: "Meta feed",
    pixelWidth: 1080,
    pixelHeight: 1350,
    aspectRatio: "4:5",
  },
  { name: "Story", aspectRatio: "9:16" },
];

async function commitTofRequest(
  fixture: BaseFixture,
  overrides: Record<string, string>,
  sources: readonly unknown[],
): Promise<{
  readonly workflowId: (typeof generationWorkflows.$inferSelect)["id"];
  readonly launchEventId: (typeof outboxEvents.$inferSelect)["id"];
}> {
  const form = new FormData();
  form.set("outputMode", "image_and_copy");
  form.set("quantity", "2");
  form.set("placements", JSON.stringify(PLACEMENTS));
  form.set("styleDirection", "Clean studio light");
  form.set("callToAction", "Shop now");
  form.set("requiredBadges", "Dermatologist reviewed");
  form.set("requiredClaims", "Supports the skin barrier");
  form.set("prohibitedClaims", "Cures eczema");
  form.set("textOverlayRequirements", "Badge top-left");
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    generationRequestSubmissionSchema.parse({
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: parseAdBriefForm("tof_ad", form),
      sources,
    }),
    NOW,
  );
  return {
    workflowId: committed.workflowId,
    launchEventId: committed.launchOutboxEventId,
  };
}

async function claimExecution(
  workflowId: (typeof generationWorkflows.$inferSelect)["id"],
  sdkRunId: string,
): Promise<void> {
  await applyGenerationLaunchEvent(db, {
    workflowId,
    event: { type: "claim-execution", sdkRunId },
    now: NOW,
  });
}

function tofOutput(
  marker: string,
  imageDirections: readonly [string, string],
): unknown {
  return {
    deliverableKind: "tof_ad",
    items: [
      {
        placementName: "Meta feed",
        copy: {
          headline: marker,
          primaryText: "Governed first-item copy about the morning routine.",
          callToAction: "Shop now",
          overlayText: "Dermatologist reviewed",
        },
        imageDirection: imageDirections[0],
      },
      {
        placementName: "Story",
        copy: {
          headline: `${marker} — vertical`,
          primaryText: "Governed second-item copy.",
          callToAction: "Shop now",
        },
        imageDirection: imageDirections[1],
      },
    ],
  };
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("top-of-funnel ad vertical slice against Postgres", () => {
  it("produces placement-aware copy and private images with complete provenance, keeping a rejected attempt's images unpublished and unmodified across the bounded retry", async () => {
    const fixture = await baseFixture("tof_slice");
    const configuration = await activeTofConfiguration(fixture, 2);
    try {
      const productShot = await approvedLibraryAsset(fixture, "product_shot");
      const { workflowId, launchEventId } = await commitTofRequest(
        fixture,
        {},
        [
          {
            kind: "library_reference",
            assetId: productShot.id,
            purpose: "product_visual",
            selectionMethod: "exact",
          },
        ],
      );

      // The committed request persists the deliverable's placement-aware
      // structured context and the exact source identity before any
      // external work.
      const workflowRow = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, workflowId)),
      );
      expect(workflowRow).toMatchObject({
        deliverableKind: "tof_ad",
        status: "queued",
        creatorBriefDeadlineAt: null,
      });
      expect(workflowRow.briefContext).toEqual({
        deliverableKind: "tof_ad",
        outputMode: "image_and_copy",
        quantity: 2,
        placements: PLACEMENTS,
        styleDirection: "Clean studio light",
        callToAction: "Shop now",
        requiredBadges: ["Dermatologist reviewed"],
        requiredClaims: ["Supports the skin barrier"],
        prohibitedClaims: ["Cures eczema"],
        textOverlayRequirements: "Badge top-left",
      });
      const sourceRows = await db
        .select()
        .from(generationSources)
        .where(eq(generationSources.generationWorkflowId, workflowId));
      expect(sourceRows).toHaveLength(1);
      expect(sourceRows[0]).toMatchObject({
        kind: "library_reference",
        purpose: "product_visual",
        selectionMethod: "exact",
        assetId: productShot.id,
        assetChecksumSha256: productShot.checksumSha256,
      });

      await claimExecution(workflowId, "wrun_db_test_tof");
      const blob = recordingBlob();
      const provider = new ScriptedAdProvider({
        directions: [
          { summary: "A misspelled overlay concept", embedding: [1, 0] },
          { summary: "A calm mirror-moment hook", embedding: [0, 1] },
        ],
        outputs: [
          {
            marker: "Glow that reads wrong",
            content: tofOutput("Glow that reads wrong", [
              "Product on a shelf with a misspelled overlay.",
              "Vertical scene with a misspelled overlay.",
            ]),
            embedding: [1, 0],
          },
          {
            marker: "The five-second mirror check",
            content: tofOutput("The five-second mirror check", [
              "Product on a marble shelf in soft morning light.",
              "Vertical bathroom scene with the product centered.",
            ]),
            embedding: [0, 1],
          },
        ],
        evaluations: [BRAND_UNSAFE_EVALUATION, PASSING_EVALUATION],
        images: [
          { pixelWidth: 1080, pixelHeight: 1350 },
          { pixelWidth: 1080, pixelHeight: 1920 },
          { pixelWidth: 1080, pixelHeight: 1350 },
          { pixelWidth: 1080, pixelHeight: 1920 },
        ],
      });
      const result = await runGenerationKernel({
        db,
        blob,
        exactCopyKeys,
        workflowId,
        launchId: logicalWorkflowLaunchId(launchEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider,
      });
      expect(result.status).toBe("completed");

      // Every image request carried its committed placement: exact pixel
      // dimensions become the provider size, an aspect-only placement does
      // not, and the item's own content rides along as untrusted evidence.
      expect(provider.imageRequests).toHaveLength(4);
      expect(provider.imageRequests[0]?.parameters.imageSize).toBe("1080x1350");
      expect(provider.imageRequests[1]?.parameters.imageSize).toBeUndefined();
      expect(provider.imageRequests[0]?.untrustedReference).toMatchObject({
        contract: "generation_image_evidence_v1",
        generatedItem: {
          itemIndex: 0,
          requestedPlacement: PLACEMENTS[0],
        },
      });
      expect(provider.imageRequests[1]?.untrustedReference).toMatchObject({
        generatedItem: { itemIndex: 1, requestedPlacement: PLACEMENTS[1] },
      });
      // The quality/brand/claims evaluator judged the two generated rasters
      // together with the approved product visual, on both attempts.
      expect(
        provider.structuredRequests
          .filter((request) => request.outputName === "generation_evaluation")
          .map((request) => request.imageCount),
      ).toEqual([3, 3]);

      // Attempt lineage: the visual brand-safety rejection is preserved
      // verbatim and the bounded retry is a new attempt and a new immutable
      // version that received the rejection as avoidance context.
      const attempts = await db
        .select()
        .from(generationAttempts)
        .where(eq(generationAttempts.generationWorkflowId, workflowId))
        .orderBy(asc(generationAttempts.attemptNumber));
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toMatchObject({
        attemptNumber: 1,
        status: "rejected",
        parentAttemptId: null,
        evaluation: BRAND_UNSAFE_EVALUATION,
      });
      expect(attempts[1]).toMatchObject({
        attemptNumber: 2,
        status: "accepted",
        parentAttemptId: attempts[0]?.id,
      });
      const directionRequests = provider.structuredRequests.filter(
        (request) => request.outputName === "generation_candidate_direction",
      );
      expect(directionRequests).toHaveLength(2);
      const retryEvidence = JSON.stringify(directionRequests[1]?.reference);
      expect(retryEvidence).toContain("A misspelled overlay concept");
      expect(retryEvidence).toContain("misspells the product name");

      // Immutable output versions with full provenance (§4.5, invariant 5):
      // exact prompt and text-route versions, provider response, aggregate
      // usage including both image operations, and temporary retention.
      const outputs = await db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.generationWorkflowId, workflowId))
        .orderBy(asc(generationOutputs.versionNumber));
      expect(outputs).toHaveLength(2);
      const rejectedOutput = outputs[0];
      const accepted = outputs[1];
      expect(rejectedOutput).toMatchObject({
        versionNumber: 1,
        generationAttemptId: attempts[0]?.id,
      });
      expect(accepted).toMatchObject({
        versionNumber: 2,
        deliverableKind: "tof_ad",
        generationAttemptId: attempts[1]?.id,
        promptVersionId: configuration.promptVersion.id,
        modelRouteVersionId: configuration.textRouteVersion.id,
        usage: {
          inputTokens: 15,
          outputTokens: 21,
          totalTokens: 36,
          imageCount: 2,
        },
        retentionClass: "temporary",
        deletedAt: null,
        expiresAt: EXPIRES_AT,
      });
      expect(accepted?.providerResponseId).toMatch(/^resp_generation_output_/u);
      expect(accepted?.content).toMatchObject({
        deliverableKind: "tof_ad",
        items: [
          {
            placementName: "Meta feed",
            copy: { headline: "The five-second mirror check" },
            imageDirection: "Product on a marble shelf in soft morning light.",
          },
          { placementName: "Story" },
        ],
      });
      if (rejectedOutput === undefined || accepted === undefined) {
        throw new Error("expected two output versions");
      }

      // Every generated binary is an immutable private object at a
      // server-generated pathname under this workflow's prefix, with its
      // exact checksum, safe raster format, and placement dimensions
      // recorded — for the rejected version as much as the accepted one.
      const files = await db
        .select()
        .from(generationOutputFiles)
        .where(eq(generationOutputFiles.generationWorkflowId, workflowId))
        .orderBy(
          asc(generationOutputFiles.generationOutputId),
          asc(generationOutputFiles.itemIndex),
        );
      expect(files).toHaveLength(4);
      expect(new Set(files.map((file) => file.pathname)).size).toBe(4);
      expect(blob.writtenPaths).toHaveLength(4);
      for (const file of files) {
        expect(file.pathname).toBe(
          `generated/${workflowId}/${file.generationOutputId}/${file.id}.png`,
        );
        const bytes = blob.bytesByPathname.get(file.pathname);
        if (bytes === undefined) throw new Error("expected written bytes");
        expect(file).toMatchObject({
          kind: "image",
          contentType: "image/png",
          sizeInBytes: bytes.byteLength,
          checksumSha256: checksumOf(bytes),
          pixelWidth: 1080,
          pixelHeight: file.itemIndex === 0 ? 1350 : 1920,
        });
      }
      expect(
        files.filter((file) => file.generationOutputId === rejectedOutput.id),
      ).toHaveLength(2);
      const acceptedFiles = files.filter(
        (file) => file.generationOutputId === accepted.id,
      );
      expect(acceptedFiles.map((file) => file.itemIndex)).toEqual([0, 1]);

      // Each binary's immutable pre-write receipt agrees with the file row
      // and carries the temporary expiry intent from birth.
      const intents = await db
        .select()
        .from(generationOutputFileWriteIntents)
        .where(
          eq(generationOutputFileWriteIntents.generationWorkflowId, workflowId),
        );
      expect(intents).toHaveLength(4);
      for (const intent of intents) {
        const file = files.find((one) => one.id === intent.id);
        expect(file).toBeDefined();
        expect(intent).toMatchObject({
          pathname: file?.pathname,
          checksumSha256: file?.checksumSha256,
          itemIndex: file?.itemIndex,
          expiresAt: EXPIRES_AT,
        });
      }

      // The provider-operation ledger names every image effect with its
      // persisted replay material.
      const imageOperations = (
        await db
          .select()
          .from(generationProviderOperations)
          .where(
            eq(generationProviderOperations.generationWorkflowId, workflowId),
          )
      ).filter((operation) => operation.kind === "image_generation");
      expect(imageOperations).toHaveLength(4);
      for (const operation of imageOperations) {
        expect(operation).toMatchObject({
          status: "succeeded",
          modelRouteVersionId: configuration.imageRouteVersion.id,
          usage: { ...USAGE, imageCount: 1 },
        });
        expect(operation.providerResponseId).toMatch(/^resp_image_/u);
        expect(operation.result).toMatchObject({
          kind: "image",
          contentType: "image/png",
        });
      }

      // Novelty evidence: both stages for the accepted attempt, the
      // candidate stage only for the attempt rejected at evaluation.
      const decisions = await db
        .select({
          attemptId: generationNoveltyDecisions.generationAttemptId,
          stage: generationNoveltyDecisions.stage,
          outcome: generationNoveltyDecisions.outcome,
        })
        .from(generationNoveltyDecisions)
        .where(eq(generationNoveltyDecisions.generationWorkflowId, workflowId));
      expect(
        decisions
          .filter((decision) => decision.attemptId === attempts[1]?.id)
          .map((decision) => `${decision.stage}:${decision.outcome}`)
          .sort(),
      ).toEqual(["candidate_direction:novel", "output:novel"]);
      expect(
        decisions
          .filter((decision) => decision.attemptId === attempts[0]?.id)
          .map((decision) => `${decision.stage}:${decision.outcome}`),
      ).toEqual(["candidate_direction:novel"]);

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: { type: "complete-successfully", sdkRunId: "wrun_db_test_tof" },
        now: NOW,
      });
      // The durable read model publishes only the accepted temporary version
      // and mints exact-path short-lived reads for its files alone; the
      // rejected version's images stay persisted, private, and unpublished.
      const readModel = await loadGenerationWorkflow(
        db,
        blob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.workflow.status).toBe("completed");
      expect(readModel.outputs.map((output) => output.id)).toEqual([
        accepted.id,
      ]);
      expect(readModel.files).toHaveLength(2);
      expect(
        readModel.files.every(
          (file) => file.generationOutputId === accepted.id,
        ),
      ).toBe(true);
      expect(readModel.files.map((file) => file.itemIndex)).toEqual([0, 1]);
      for (const file of readModel.files) {
        expect(file.read.url).toMatch(
          new RegExp(
            `^https://blob\\.example\\.test/generated/${workflowId}/`,
            "u",
          ),
        );
      }
      expect([...blob.grantedPaths].sort()).toEqual(
        acceptedFiles.map((file) => file.pathname).sort(),
      );
    } finally {
      await retireTofConfiguration(configuration);
    }
  });

  it("bounds the requested quantity by the active policy at commit and reports that ceiling to the workspace", async () => {
    const fixture = await baseFixture("tof_quantity");
    const configuration = await activeTofConfiguration(fixture, 1);
    try {
      await expect(
        commitTofRequest(fixture, { quantity: "11" }, []),
      ).rejects.toMatchObject({ status: 409 });
      const { workflowId } = await commitTofRequest(
        fixture,
        { quantity: "10" },
        [],
      );
      const workspace = await loadAdWorkspace(db, fixture.auth, "tof_ad");
      expect(workspace.kind).toBe("tof_ad");
      expect(workspace.quantityCeiling).toBe(10);
      expect(workspace.recentWorkflows.map((row) => row.id)).toEqual([
        workflowId,
      ]);
      expect(
        (await loadAdWorkspace(db, fixture.auth, "bof_ad")).recentWorkflows,
      ).toEqual([]);
    } finally {
      await retireTofConfiguration(configuration);
    }
  });

  it("keeps a completed image and its receipt when a later image fails, then retries the terminal run as a fresh audited commit", async () => {
    const fixture = await baseFixture("tof_partial");
    const configuration = await activeTofConfiguration(fixture, 1);
    try {
      const productShot = await approvedLibraryAsset(fixture, "partial_shot");
      const { workflowId, launchEventId } = await commitTofRequest(
        fixture,
        {},
        [
          {
            kind: "library_reference",
            assetId: productShot.id,
            purpose: "product_visual",
            selectionMethod: "semantic_search",
          },
          {
            kind: "pasted_text",
            text: "Competitor hook notes to learn from in substance.",
            purpose: "benchmark_reference",
          },
        ],
      );

      // A queued (non-terminal) run refuses retry.
      await expect(
        retryAdGeneration(db, fixture.auth, "tof_ad", workflowId, NOW),
      ).rejects.toMatchObject({ status: 409 });

      await claimExecution(workflowId, "wrun_db_test_tof_partial");
      const blob = recordingBlob();
      const provider = new ScriptedAdProvider({
        directions: [
          {
            summary: "A two-item hook whose second image fails",
            embedding: [1, 0],
          },
        ],
        outputs: [
          {
            marker: "Second image fails",
            content: tofOutput("Second image fails", [
              "First governed image direction.",
              "Second governed image direction.",
            ]),
            embedding: [1, 0],
          },
        ],
        evaluations: [],
        images: [
          { pixelWidth: 1080, pixelHeight: 1350 },
          {
            failure: new OpenAIGenerationError(
              "terminal",
              "provider_request_rejected",
              "Injected terminal second-image failure.",
            ),
          },
        ],
      });
      await expect(
        runGenerationKernel({
          db,
          blob,
          exactCopyKeys,
          workflowId,
          launchId: logicalWorkflowLaunchId(launchEventId),
          now: NOW,
          operationBoundary: OPERATION_BOUNDARY,
          provider,
        }),
      ).resolves.toEqual({
        status: "failed",
        failureCode: "provider_request_rejected",
      });

      // The completed first image and its immutable receipt survive; no
      // output version was published for the partial run.
      expect(blob.writtenPaths).toHaveLength(1);
      const intents = await db
        .select()
        .from(generationOutputFileWriteIntents)
        .where(
          eq(generationOutputFileWriteIntents.generationWorkflowId, workflowId),
        );
      expect(intents).toHaveLength(1);
      const firstBytes = blob.bytesByPathname.get(blob.writtenPaths[0] ?? "");
      if (firstBytes === undefined) throw new Error("expected written bytes");
      expect(intents[0]).toMatchObject({
        itemIndex: 0,
        pathname: blob.writtenPaths[0],
        checksumSha256: checksumOf(firstBytes),
        pixelWidth: 1080,
        pixelHeight: 1350,
        expiresAt: EXPIRES_AT,
      });
      expect(
        await db
          .select()
          .from(generationOutputs)
          .where(eq(generationOutputs.generationWorkflowId, workflowId)),
      ).toEqual([]);
      const attempts = await db
        .select()
        .from(generationAttempts)
        .where(eq(generationAttempts.generationWorkflowId, workflowId));
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({
        status: "failed",
        errorCode: "provider_request_rejected",
      });
      const imageOperations = (
        await db
          .select()
          .from(generationProviderOperations)
          .where(
            eq(generationProviderOperations.generationWorkflowId, workflowId),
          )
          .orderBy(asc(generationProviderOperations.createdAt))
      ).filter((operation) => operation.kind === "image_generation");
      expect(imageOperations.map((operation) => operation.status)).toEqual([
        "succeeded",
        "failed",
      ]);
      expect(imageOperations[1]?.lastErrorCode).toBe(
        "provider_request_rejected",
      );

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "fail-execution",
          sdkRunId: "wrun_db_test_tof_partial",
        },
        failureCode: "provider_request_rejected",
        now: NOW,
      });

      // Kind and ownership scoping both answer 404.
      await expect(
        retryAdGeneration(db, fixture.auth, "bof_ad", workflowId, NOW),
      ).rejects.toMatchObject({ status: 404 });
      const stranger = await baseFixture("tof_partial_stranger");
      await expect(
        loadAdRetrySnapshot(db, stranger.auth, "tof_ad", workflowId),
      ).rejects.toMatchObject({ status: 404 });

      const committed = await retryAdGeneration(
        db,
        fixture.auth,
        "tof_ad",
        workflowId,
        NOW,
      );
      expect(committed.workflowId).not.toBe(workflowId);

      // The fresh run carries the identical persisted brief and re-selected
      // sources; the original run, its receipt, and its bytes are untouched.
      const original = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, workflowId)),
      );
      const retried = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, committed.workflowId)),
      );
      expect(original.status).toBe("failed");
      expect(retried.status).toBe("queued");
      expect(retried.deliverableKind).toBe("tof_ad");
      expect(retried.briefContext).toEqual(original.briefContext);
      expect(retried.productId).toBe(original.productId);
      const retriedSources = await db
        .select()
        .from(generationSources)
        .where(
          eq(generationSources.generationWorkflowId, committed.workflowId),
        );
      expect(retriedSources).toHaveLength(2);
      expect(
        retriedSources.find((row) => row.kind === "library_reference"),
      ).toMatchObject({
        purpose: "product_visual",
        selectionMethod: "semantic_search",
        assetId: productShot.id,
        assetChecksumSha256: productShot.checksumSha256,
      });
      expect(
        retriedSources.find((row) => row.kind === "pasted_text"),
      ).toMatchObject({
        pastedText: "Competitor hook notes to learn from in substance.",
      });
      expect(
        await db
          .select()
          .from(generationOutputFileWriteIntents)
          .where(
            eq(
              generationOutputFileWriteIntents.generationWorkflowId,
              workflowId,
            ),
          ),
      ).toEqual(intents);
      expect(blob.writtenPaths).toHaveLength(1);
      expect(
        await db
          .select()
          .from(generationOutputFileWriteIntents)
          .where(
            eq(
              generationOutputFileWriteIntents.generationWorkflowId,
              committed.workflowId,
            ),
          ),
      ).toEqual([]);

      // Durable launch identity and append-only retry lineage.
      const launchEvents = await db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.id, retried.launchOutboxEventId));
      expect(launchEvents[0]).toMatchObject({
        eventType: GENERATION_RUN_REQUESTED_EVENT_TYPE,
        payload: expect.objectContaining({
          workflowId: committed.workflowId,
          continuation: {
            clerkUserId: fixture.auth.clerkUserId,
            clerkSessionId: fixture.auth.clerkSessionId,
          },
        }),
      });
      const retryAudits = await db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.targetId, committed.workflowId));
      expect(retryAudits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "generation.workflow.retried",
            actorUserId: fixture.user.id,
            metadata: expect.objectContaining({
              deliverableKind: "tof_ad",
              retriedFromWorkflowId: workflowId,
            }),
          }),
        ]),
      );

      // A run that consumed a single-use temporary upload refuses retry.
      const workflowInputAsset = first(
        await db
          .insert(assets)
          .values({
            createdByUserId: fixture.user.id,
            purpose: "workflow_input",
            originalFilename: `${reserved("upload")}.png`,
            contentType: "image/png",
            processingStatus: "ready",
            referenceStatus: "none",
            retentionClass: "temporary",
            checksumSha256: sha256ChecksumSchema.parse("34".repeat(32)),
            expiresAt: new Date(NOW.getTime() + 86_400_000),
          })
          .returning(),
      );
      const consumedRun = first(
        await db
          .insert(generationWorkflows)
          .values({
            createdByUserId: fixture.user.id,
            deliverableKind: "tof_ad",
            productId: fixture.productId,
            audienceId: fixture.audienceId,
            funnelId: fixture.funnelId,
            briefContext: original.briefContext,
            launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
            status: "failed",
            executionBindingKind: "unassigned",
            failureCode: "no_acceptable_candidate",
            terminalAt: NOW,
          })
          .returning(),
      );
      await db.insert(generationSources).values({
        generationWorkflowId: consumedRun.id,
        kind: "workflow_input",
        purpose: "product_visual",
        selectionMethod: "exact",
        assetId: workflowInputAsset.id,
        assetChecksumSha256: workflowInputAsset.checksumSha256,
      });
      await expect(
        retryAdGeneration(db, fixture.auth, "tof_ad", consumedRun.id, NOW),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await retireTofConfiguration(configuration);
    }
  });
});
