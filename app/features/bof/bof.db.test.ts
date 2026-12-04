import { createHash, randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import { parseAdBriefForm } from "~/features/ad-deliverables/ad-brief-form";
import { retryAdGeneration } from "~/features/ad-deliverables/ad-retry.server";
import { loadAdWorkspace } from "~/features/ad-deliverables/ad-workspace.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  auditEvents,
  audiences,
  exactCopyCohorts,
  funnels,
  generationAttempts,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationProviderOperations,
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
import type { OpenAIGenerationGateway } from "~/lib/openai/openai-generation.server";
import type {
  BlobGateway,
  GeneratedBlobGateway,
} from "~/lib/storage/storage.types";
import { logicalWorkflowLaunchId } from "~/lib/workflows/workflow-identity";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  generationRequestSubmissionSchema,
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

import { BOF_AD_PROMPT_POLICY } from "./bof-prompt-policy";

const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const V1 = configVersionLabelSchema.parse("v1");
const NOW = new Date("2026-09-01T21:00:00.000Z");
const EXPIRES_AT = new Date("2026-10-01T21:00:00.000Z");
const OPERATION_BOUNDARY = createGenerationOperationBoundary({
  now: () => NOW,
});
const USAGE: GenerationUsage = {
  inputTokens: 5,
  outputTokens: 7,
  totalTokens: 12,
};
const PASSING_EVALUATION: GenerationEvaluation = {
  qualityScore: 0.91,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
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
        destination: "Checkout",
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

interface BofConfiguration {
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly template: typeof promptTemplates.$inferSelect;
  readonly promptVersion: typeof promptVersions.$inferSelect;
  readonly textRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly embeddingRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly imageRouteVersion: typeof modelRouteVersions.$inferSelect;
}

async function activeBofConfiguration(
  fixture: BaseFixture,
  attemptBudget: number,
): Promise<BofConfiguration> {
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
        deliverableKind: BOF_AD_PROMPT_POLICY.deliverableKind,
        name: reserved("bof_prompt"),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const promptVersion = first(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: BOF_AD_PROMPT_POLICY.versionLabel,
        content: BOF_AD_PROMPT_POLICY.content,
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
  const cohorts = await db
    .select()
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"))
    .limit(1);
  if (cohorts[0] === undefined) {
    await db.insert(exactCopyCohorts).values({
      canonicalizerVersion: V1,
      hashAlgorithmVersion: V1,
      keyVersion: V1,
      status: "current",
      createdByUserId: fixture.user.id,
    });
  }
  return {
    policy,
    template,
    promptVersion,
    textRouteVersion,
    embeddingRouteVersion,
    imageRouteVersion,
  };
}

async function retireBofConfiguration(
  configuration: BofConfiguration,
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

function requireOperationSignal(signal: AbortSignal | undefined): AbortSignal {
  if (signal === undefined) {
    throw new Error("generation external operation requires a deadline signal");
  }
  return signal;
}

interface RecordingBlob extends BlobGateway, GeneratedBlobGateway {
  readonly bytesByPathname: Map<string, Uint8Array>;
  readonly grantedPaths: string[];
}

function recordingBlob(): RecordingBlob {
  const bytesByPathname = new Map<string, Uint8Array>();
  const grantedPaths: string[] = [];
  return {
    bytesByPathname,
    grantedPaths,
    async issueUploadToken() {
      throw new Error("BOF DB test did not expect an upload token");
    },
    async createReadGrant(pathname, validUntil = NOW.getTime() + 60_000) {
      grantedPaths.push(pathname);
      return { url: `https://blob.example.test/${pathname}`, validUntil };
    },
    async head() {
      throw new Error("BOF DB test did not expect Blob metadata");
    },
    async headIfExists(_pathname, signal) {
      requireOperationSignal(signal);
      return null;
    },
    async delete() {},
    async readBytes(pathname, _maximumBytes, signal) {
      requireOperationSignal(signal);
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
    },
  };
}

const exactCopyKeys = {
  resolve: (version: string) =>
    version === V1 ? Uint8Array.from({ length: 32 }, () => 9) : undefined,
};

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

/** A single-attempt copy-and-image provider: one direction, one output, one
 * passing evaluation, and the scripted image dimensions per call. */
class OneShotAdProvider implements OpenAIGenerationGateway {
  readonly calls: string[] = [];
  readonly imageRequests: Array<
    Parameters<OpenAIGenerationGateway["image"]>[0]
  > = [];
  private imageIndex = 0;

  constructor(
    private readonly script: {
      readonly summary: string;
      readonly marker: string;
      readonly output: unknown;
      readonly images: ReadonlyArray<{
        readonly pixelWidth: number;
        readonly pixelHeight: number;
      }>;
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
    this.calls.push(input.outputName);
    let raw: unknown;
    if (input.outputName === "generation_candidate_direction") {
      raw = { summary: this.script.summary, keyElements: ["bundle"] };
    } else if (input.outputName === "generation_output") {
      raw = this.script.output;
    } else if (input.outputName === "generation_evaluation") {
      raw = PASSING_EVALUATION;
    } else if (
      input.outputName === "generation_visual_novelty_representation"
    ) {
      const evidence = visualEvidenceSchema.parse(input.untrustedReference);
      raw = {
        images: evidence.generatedImages.map((file) => ({
          attachmentIndex: file.attachmentIndex,
          itemIndex: file.itemIndex,
          summary: "A product-forward bundle hero.",
          visibleText: ["30-day guarantee"],
          subjects: ["Product bundle"],
          productDepictions: ["Three boxes front-facing"],
          composition: "Centered bundle on white.",
          colors: ["White", "Gold"],
          styles: ["Clean studio photograph"],
        })),
      };
    } else {
      throw new Error(`unscripted structured call: ${input.outputName}`);
    }
    return {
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
    return {
      responseId: `embedding:${input.operationId}`,
      embedding: input.value.includes(this.script.marker) ? [0, 1] : [1, 0],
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
    if (scripted === undefined) {
      throw new Error("BOF copy-only generation must not call the image lane");
    }
    return {
      responseId: `resp_image_${input.operationId}`,
      bytes: Uint8Array.from([this.imageIndex, 8, 8, 8]),
      contentType: "image/png",
      pixelWidth: scripted.pixelWidth,
      pixelHeight: scripted.pixelHeight,
      usage: { ...USAGE, imageCount: 1 },
    };
  }
}

async function commitBofRequest(
  fixture: BaseFixture,
  overrides: Record<string, string>,
): Promise<{
  readonly workflowId: (typeof generationWorkflows.$inferSelect)["id"];
  readonly launchEventId: (typeof outboxEvents.$inferSelect)["id"];
}> {
  const form = new FormData();
  form.set("outputMode", "copy_only");
  form.set("quantity", "2");
  form.set(
    "placements",
    JSON.stringify([{ name: "Square", aspectRatio: "1:1" }]),
  );
  form.set("offer", "Bundle and save 25%");
  form.set("callToAction", "Buy the bundle");
  form.set("requiredBadges", "30-day guarantee");
  form.set("prohibitedClaims", "Cures eczema");
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    generationRequestSubmissionSchema.parse({
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: parseAdBriefForm("bof_ad", form),
      sources: [],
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

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("bottom-of-funnel ad vertical slice against Postgres", () => {
  it("produces copy-only items with full provenance and never touches the image lane", async () => {
    const fixture = await baseFixture("bof_copy");
    const configuration = await activeBofConfiguration(fixture, 1);
    try {
      const { workflowId, launchEventId } = await commitBofRequest(fixture, {});
      expect(
        first(
          await db
            .select()
            .from(generationWorkflows)
            .where(eq(generationWorkflows.id, workflowId)),
        ).briefContext,
      ).toMatchObject({
        deliverableKind: "bof_ad",
        outputMode: "copy_only",
        quantity: 2,
        offer: "Bundle and save 25%",
        requiredBadges: ["30-day guarantee"],
      });

      await claimExecution(workflowId, "wrun_db_test_bof_copy");
      const blob = recordingBlob();
      const provider = new OneShotAdProvider({
        summary: "Two objection-handling bundle arguments",
        marker: "Why the bundle costs less",
        output: {
          deliverableKind: "bof_ad",
          items: [
            {
              placementName: "Square",
              copy: {
                headline: "Why the bundle costs less",
                primaryText: "Governed value argument from the offer.",
                callToAction: "Buy the bundle",
              },
            },
            {
              placementName: "Square",
              copy: {
                headline: "Backed by the 30-day guarantee",
                primaryText: "Governed guarantee argument.",
                description: "Try it for a month.",
                callToAction: "Buy the bundle",
              },
            },
          ],
        },
        images: [],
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
      expect(provider.imageRequests).toEqual([]);
      expect(provider.calls).not.toContain(
        "generation_visual_novelty_representation",
      );

      const outputs = await db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.generationWorkflowId, workflowId));
      expect(outputs).toHaveLength(1);
      const accepted = first(outputs);
      expect(accepted).toMatchObject({
        versionNumber: 1,
        deliverableKind: "bof_ad",
        promptVersionId: configuration.promptVersion.id,
        modelRouteVersionId: configuration.textRouteVersion.id,
        usage: USAGE,
        retentionClass: "temporary",
        expiresAt: EXPIRES_AT,
      });
      expect(accepted.content).toMatchObject({
        deliverableKind: "bof_ad",
        items: [
          {
            placementName: "Square",
            copy: { headline: "Why the bundle costs less" },
          },
          {
            placementName: "Square",
            copy: { headline: "Backed by the 30-day guarantee" },
          },
        ],
      });
      expect(
        await db
          .select()
          .from(generationOutputFiles)
          .where(eq(generationOutputFiles.generationWorkflowId, workflowId)),
      ).toEqual([]);
      const operations = await db
        .select({ kind: generationProviderOperations.kind })
        .from(generationProviderOperations)
        .where(
          eq(generationProviderOperations.generationWorkflowId, workflowId),
        );
      expect(operations.some((row) => row.kind === "image_generation")).toBe(
        false,
      );

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_db_test_bof_copy",
        },
        now: NOW,
      });
      const readModel = await loadGenerationWorkflow(
        db,
        blob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.outputs.map((output) => output.id)).toEqual([
        accepted.id,
      ]);
      expect(readModel.files).toEqual([]);
      expect(blob.grantedPaths).toEqual([]);
    } finally {
      await retireBofConfiguration(configuration);
    }
  });

  it("produces image-only items as private placement-sized rasters with per-file provenance", async () => {
    const fixture = await baseFixture("bof_image");
    const configuration = await activeBofConfiguration(fixture, 1);
    try {
      const { workflowId, launchEventId } = await commitBofRequest(fixture, {
        outputMode: "image_only",
        quantity: "1",
        placements: JSON.stringify([
          { name: "Square", pixelWidth: 1080, pixelHeight: 1080 },
        ]),
      });
      await claimExecution(workflowId, "wrun_db_test_bof_image");
      const blob = recordingBlob();
      const provider = new OneShotAdProvider({
        summary: "A product-forward bundle hero",
        marker: "guarantee badge bottom-right",
        output: {
          deliverableKind: "bof_ad",
          items: [
            {
              placementName: "Square",
              imageDirection:
                "The bundle centered on white with the guarantee badge bottom-right.",
            },
          ],
        },
        images: [{ pixelWidth: 1080, pixelHeight: 1080 }],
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
      expect(provider.imageRequests).toHaveLength(1);
      expect(provider.imageRequests[0]?.parameters.imageSize).toBe("1080x1080");

      const accepted = first(
        await db
          .select()
          .from(generationOutputs)
          .where(eq(generationOutputs.generationWorkflowId, workflowId)),
      );
      expect(accepted.usage).toEqual({
        inputTokens: 10,
        outputTokens: 14,
        totalTokens: 24,
        imageCount: 1,
      });
      expect(accepted.content).toEqual({
        deliverableKind: "bof_ad",
        items: [
          {
            placementName: "Square",
            imageDirection:
              "The bundle centered on white with the guarantee badge bottom-right.",
          },
        ],
      });
      const files = await db
        .select()
        .from(generationOutputFiles)
        .where(eq(generationOutputFiles.generationWorkflowId, workflowId));
      expect(files).toHaveLength(1);
      const file = first(files);
      const bytes = blob.bytesByPathname.get(file.pathname);
      if (bytes === undefined) throw new Error("expected written bytes");
      expect(file).toMatchObject({
        generationOutputId: accepted.id,
        kind: "image",
        itemIndex: 0,
        pathname: `generated/${workflowId}/${accepted.id}/${file.id}.png`,
        contentType: "image/png",
        pixelWidth: 1080,
        pixelHeight: 1080,
        sizeInBytes: bytes.byteLength,
        checksumSha256: checksumOf(bytes),
      });
      const imageOperation = first(
        (
          await db
            .select()
            .from(generationProviderOperations)
            .where(
              eq(generationProviderOperations.generationWorkflowId, workflowId),
            )
        ).filter((operation) => operation.kind === "image_generation"),
      );
      expect(imageOperation).toMatchObject({
        status: "succeeded",
        modelRouteVersionId: configuration.imageRouteVersion.id,
        result: {
          kind: "image",
          fileId: file.id,
          pathname: file.pathname,
          itemIndex: 0,
          checksumSha256: file.checksumSha256,
        },
      });

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_db_test_bof_image",
        },
        now: NOW,
      });
      const readModel = await loadGenerationWorkflow(
        db,
        blob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.files).toHaveLength(1);
      expect(readModel.files[0]).toMatchObject({
        id: file.id,
        itemIndex: 0,
        pixelWidth: 1080,
        pixelHeight: 1080,
        read: { url: `https://blob.example.test/${file.pathname}` },
      });
      expect(blob.grantedPaths).toEqual([file.pathname]);
    } finally {
      await retireBofConfiguration(configuration);
    }
  });

  it("retries a terminal run only through its own kind scope and lists it in its own workspace", async () => {
    const fixture = await baseFixture("bof_retry");
    const configuration = await activeBofConfiguration(fixture, 1);
    try {
      const { workflowId } = await commitBofRequest(fixture, {});
      await claimExecution(workflowId, "wrun_db_test_bof_retry");
      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: { type: "fail-execution", sdkRunId: "wrun_db_test_bof_retry" },
        failureCode: "no_acceptable_candidate",
        now: NOW,
      });

      await expect(
        retryAdGeneration(db, fixture.auth, "tof_ad", workflowId, NOW),
      ).rejects.toMatchObject({ status: 404 });
      const committed = await retryAdGeneration(
        db,
        fixture.auth,
        "bof_ad",
        workflowId,
        NOW,
      );
      const retried = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, committed.workflowId)),
      );
      expect(retried).toMatchObject({
        deliverableKind: "bof_ad",
        status: "queued",
      });
      expect(
        await db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.targetId, committed.workflowId)),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "generation.workflow.retried",
            metadata: expect.objectContaining({
              deliverableKind: "bof_ad",
              retriedFromWorkflowId: workflowId,
            }),
          }),
        ]),
      );
      const attempts = await db
        .select()
        .from(generationAttempts)
        .where(
          eq(generationAttempts.generationWorkflowId, committed.workflowId),
        )
        .orderBy(asc(generationAttempts.attemptNumber));
      expect(attempts).toEqual([]);

      const workspace = await loadAdWorkspace(db, fixture.auth, "bof_ad");
      expect(workspace.recentWorkflows.map((row) => row.id).sort()).toEqual(
        [workflowId, committed.workflowId].sort(),
      );
      expect(
        (await loadAdWorkspace(db, fixture.auth, "tof_ad")).recentWorkflows,
      ).toEqual([]);
    } finally {
      await retireBofConfiguration(configuration);
    }
  });
});
