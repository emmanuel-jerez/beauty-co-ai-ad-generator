import { createHash, randomUUID } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { z } from "zod";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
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
  generationOutputs,
  generationPolicies,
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
import { applyGenerationLaunchEvent } from "~/lib/generation/lifecycle.server";
import { runGenerationKernel } from "~/lib/generation/kernel.server";
import { commitGenerationRequest } from "~/lib/generation/request.server";
import { loadGenerationWorkflow } from "~/lib/generation/workspace.server";
import { createGenerationOperationBoundary } from "~/lib/generation/operation-boundary.server";
import type { OpenAIGenerationGateway } from "~/lib/openai/openai-generation.server";
import { logicalWorkflowLaunchId } from "~/lib/workflows/workflow-identity";
import { derivativePathname } from "~/lib/storage/storage-paths";
import type {
  BlobGateway,
  GeneratedBlobGateway,
} from "~/lib/storage/storage.types";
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

import { parseAdvertorialBriefForm } from "./advertorial-brief-form";
import { ADVERTORIAL_PROMPT_POLICY } from "./advertorial-prompt-policy";
import {
  loadTextDeliverableRetrySnapshot,
  retryTextDeliverableGeneration,
} from "~/features/text-deliverables/retry.server";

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
const PASSING_EVALUATION: GenerationEvaluation = {
  qualityScore: 0.9,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};
const CLAIMS_FAILING_EVALUATION: GenerationEvaluation = {
  ...PASSING_EVALUATION,
  qualityScore: 0.85,
  claimsCompliancePassed: false,
  claimsFindings: ["Implies a prohibited medical outcome."],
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

interface AdvertorialConfiguration {
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly template: typeof promptTemplates.$inferSelect;
  readonly promptVersion: typeof promptVersions.$inferSelect;
  readonly textRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly embeddingRouteVersion: typeof modelRouteVersions.$inferSelect;
}

/** Provision the governed records the kernel resolves, from the feature's own
 * versioned prompt policy — the same content an admin provisions through the
 * configuration surface. */
async function activeAdvertorialConfiguration(
  fixture: BaseFixture,
  attemptBudget: number,
): Promise<AdvertorialConfiguration> {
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
        deliverableKind: ADVERTORIAL_PROMPT_POLICY.deliverableKind,
        name: reserved("advertorial_prompt"),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const promptVersion = first(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: ADVERTORIAL_PROMPT_POLICY.versionLabel,
        content: ADVERTORIAL_PROMPT_POLICY.content,
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const [textRouteVersion, embeddingRouteVersion] = await Promise.all([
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
  await ensureCurrentExactCopyCohort(fixture);
  return {
    policy,
    template,
    promptVersion,
    textRouteVersion,
    embeddingRouteVersion,
  };
}

async function retireAdvertorialConfiguration(
  configuration: AdvertorialConfiguration,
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
  await db
    .update(modelRouteVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(modelRouteVersions.id, configuration.textRouteVersion.id));
  await db
    .update(modelRouteVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(modelRouteVersions.id, configuration.embeddingRouteVersion.id));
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

const PREVIEW_BYTES = Uint8Array.from([1, 2, 3]);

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
        pixelHeight: 628,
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
    pixelHeight: 628,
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

const sourceBlob = {
  async issueUploadToken() {
    throw new Error("advertorial DB test did not expect an upload token");
  },
  async createReadGrant() {
    throw new Error("advertorial DB test did not expect a read grant");
  },
  async head() {
    throw new Error("advertorial DB test did not expect Blob metadata");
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
    return PREVIEW_BYTES;
  },
  async writeBytes() {},
  async writeGeneratedBytes() {
    throw new Error("advertorial generation must not write binaries");
  },
} satisfies BlobGateway & GeneratedBlobGateway;

const exactCopyKeys = {
  resolve: (version: string) =>
    version === V1 ? Uint8Array.from({ length: 32 }, () => 9) : undefined,
};

interface ScriptedDirection {
  readonly summary: string;
  readonly embedding: readonly number[];
}

/** A text-only provider whose per-attempt behavior the test scripts, and which
 * records every structured request so avoidance evidence can be asserted. */
class ScriptedTextProvider implements OpenAIGenerationGateway {
  readonly structuredRequests: Array<{
    readonly outputName: string;
    readonly reference: unknown;
  }> = [];
  private directionIndex = 0;
  private evaluationIndex = 0;
  private outputIndex = 0;

  constructor(
    private readonly script: {
      readonly directions: readonly ScriptedDirection[];
      readonly evaluations: readonly GenerationEvaluation[];
      readonly outputs: readonly unknown[];
    },
  ) {}

  async structured<T>(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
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
    });
    let raw: unknown;
    if (input.outputName === "generation_candidate_direction") {
      const direction = this.script.directions[this.directionIndex];
      this.directionIndex += 1;
      if (direction === undefined) throw new Error("unscripted direction");
      raw = { summary: direction.summary, keyElements: ["barrier"] };
    } else if (input.outputName === "generation_output") {
      raw = this.script.outputs[this.outputIndex];
      this.outputIndex += 1;
      if (raw === undefined) throw new Error("unscripted output");
    } else if (input.outputName === "generation_evaluation") {
      raw = this.script.evaluations[this.evaluationIndex];
      this.evaluationIndex += 1;
      if (raw === undefined) throw new Error("unscripted evaluation");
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
    return {
      responseId: `embedding:${input.operationId}`,
      embedding: direction?.embedding ?? [1, 0],
      usage: USAGE,
    };
  }

  async image(): Promise<never> {
    throw new Error("advertorial generation must not call the image lane");
  }
}

async function commitAdvertorialRequest(
  fixture: BaseFixture,
  sources: readonly unknown[],
): Promise<{
  readonly workflowId: (typeof generationWorkflows.$inferSelect)["id"];
  readonly launchEventId: (typeof outboxEvents.$inferSelect)["id"];
}> {
  const form = new FormData();
  form.set("angle", "The barrier story");
  form.set("offer", "20% off the starter kit");
  form.set("structure", "Problem, discovery, evidence, resolution");
  form.set("targetWordCount", "900");
  form.set("supportingClaims", "Supports the skin barrier");
  form.set("restrictions", "No medical outcomes");
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    generationRequestSubmissionSchema.parse({
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: parseAdvertorialBriefForm(form),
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

function advertorialOutput(headline: string): unknown {
  return {
    deliverableKind: "advertorial",
    headline,
    sections: [
      {
        heading: "The problem",
        body: "Complete governed narrative copy grounded in the brief.",
      },
    ],
    callToAction: "Learn more",
  };
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("advertorial vertical slice against Postgres", () => {
  it("persists exact source and output provenance across a claims rejection and its bounded retry", async () => {
    const fixture = await baseFixture("advertorial_slice");
    const configuration = await activeAdvertorialConfiguration(fixture, 2);
    try {
      const libraryAsset = await approvedLibraryAsset(fixture, "benchmark");
      const { workflowId, launchEventId } = await commitAdvertorialRequest(
        fixture,
        [
          {
            kind: "library_reference",
            assetId: libraryAsset.id,
            purpose: "benchmark_reference",
            selectionMethod: "semantic_search",
          },
          {
            kind: "pasted_text",
            text: "Competitor advertorial notes to emulate in substance.",
            purpose: "supporting_material",
          },
        ],
      );

      // The committed request persists the deliverable's structured context
      // and the exact source identities before any external work.
      const workflowRow = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, workflowId)),
      );
      expect(workflowRow.deliverableKind).toBe("advertorial");
      expect(workflowRow.status).toBe("queued");
      expect(workflowRow.creatorBriefDeadlineAt).toBeNull();
      expect(workflowRow.briefContext).toMatchObject({
        deliverableKind: "advertorial",
        angle: "The barrier story",
        targetWordCount: 900,
        supportingClaims: ["Supports the skin barrier"],
        restrictions: ["No medical outcomes"],
      });
      const sourceRows = await db
        .select()
        .from(generationSources)
        .where(eq(generationSources.generationWorkflowId, workflowId));
      expect(sourceRows).toHaveLength(2);
      expect(
        sourceRows.find((row) => row.kind === "library_reference"),
      ).toMatchObject({
        purpose: "benchmark_reference",
        selectionMethod: "semantic_search",
        assetId: libraryAsset.id,
        assetChecksumSha256: libraryAsset.checksumSha256,
      });
      expect(
        sourceRows.find((row) => row.kind === "pasted_text"),
      ).toMatchObject({
        pastedText: "Competitor advertorial notes to emulate in substance.",
      });

      await claimExecution(workflowId, "wrun_db_test_advertorial");
      const provider = new ScriptedTextProvider({
        directions: [
          { summary: "A story implying a cure", embedding: [1, 0] },
          { summary: "A distinct barrier-first story", embedding: [0, 1] },
        ],
        evaluations: [CLAIMS_FAILING_EVALUATION, PASSING_EVALUATION],
        outputs: [
          advertorialOutput("A cure in fourteen days"),
          advertorialOutput("A calmer barrier routine"),
        ],
      });
      const result = await runGenerationKernel({
        db,
        blob: sourceBlob,
        exactCopyKeys,
        workflowId,
        launchId: logicalWorkflowLaunchId(launchEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider,
      });
      expect(result.status).toBe("completed");

      // Attempt lineage: the claims rejection is preserved verbatim and the
      // bounded retry is a new attempt and a new immutable version.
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
        evaluation: CLAIMS_FAILING_EVALUATION,
      });
      expect(attempts[1]).toMatchObject({
        attemptNumber: 2,
        status: "accepted",
        parentAttemptId: attempts[0]?.id,
      });

      // The retry attempt received the rejected attempt as avoidance context.
      const directionRequests = provider.structuredRequests.filter(
        (request) => request.outputName === "generation_candidate_direction",
      );
      expect(directionRequests).toHaveLength(2);
      const retryEvidence = JSON.stringify(directionRequests[1]?.reference);
      expect(retryEvidence).toContain("A story implying a cure");
      expect(retryEvidence).toContain("Implies a prohibited medical outcome.");

      // Immutable output versions with full provenance (§4.5, invariant 5).
      const outputs = await db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.generationWorkflowId, workflowId))
        .orderBy(asc(generationOutputs.versionNumber));
      expect(outputs).toHaveLength(2);
      expect(outputs[0]).toMatchObject({
        versionNumber: 1,
        deliverableKind: "advertorial",
      });
      const accepted = outputs[1];
      expect(accepted).toMatchObject({
        versionNumber: 2,
        deliverableKind: "advertorial",
        generationAttemptId: attempts[1]?.id,
        promptVersionId: configuration.promptVersion.id,
        modelRouteVersionId: configuration.textRouteVersion.id,
        usage: USAGE,
        retentionClass: "temporary",
        deletedAt: null,
      });
      expect(accepted?.content).toMatchObject({
        deliverableKind: "advertorial",
        headline: "A calmer barrier routine",
      });
      expect(accepted?.providerResponseId).toMatch(/^resp_generation_output_/u);
      expect(accepted?.expiresAt?.toISOString()).toBe(
        "2026-09-30T20:00:00.000Z",
      );

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_db_test_advertorial",
        },
        now: NOW,
      });
      // The durable read model publishes only the accepted temporary output.
      const readModel = await loadGenerationWorkflow(
        db,
        sourceBlob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.workflow.status).toBe("completed");
      expect(readModel.outputs).toHaveLength(1);
      expect(readModel.outputs[0]?.versionNumber).toBe(2);
    } finally {
      await retireAdvertorialConfiguration(configuration);
    }
  });

  it("keeps a repeated concept ineligible inside one active cycle", async () => {
    const fixture = await baseFixture("advertorial_cycle");
    const configuration = await activeAdvertorialConfiguration(fixture, 2);
    try {
      const { workflowId, launchEventId } = await commitAdvertorialRequest(
        fixture,
        [],
      );
      await claimExecution(workflowId, "wrun_db_test_advertorial_cycle");
      const provider = new ScriptedTextProvider({
        // The same substantive concept proposed twice in one cycle.
        directions: [
          { summary: "A story implying a cure", embedding: [1, 0] },
          { summary: "A story implying a cure", embedding: [1, 0] },
        ],
        evaluations: [CLAIMS_FAILING_EVALUATION],
        outputs: [advertorialOutput("A cure in fourteen days")],
      });
      const result = await runGenerationKernel({
        db,
        blob: sourceBlob,
        exactCopyKeys,
        workflowId,
        launchId: logicalWorkflowLaunchId(launchEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider,
      });
      expect(result).toMatchObject({
        status: "failed",
        failureCode: "no_acceptable_candidate",
      });

      const attempts = await db
        .select()
        .from(generationAttempts)
        .where(eq(generationAttempts.generationWorkflowId, workflowId))
        .orderBy(asc(generationAttempts.attemptNumber));
      expect(attempts).toHaveLength(2);
      // Attempt 1 spent provider work and was rejected at the claims gate;
      // attempt 2 repeated its concept and was rejected before any spend.
      expect(attempts[0]?.status).toBe("rejected");
      expect(attempts[1]?.status).toBe("rejected");
      const attemptTwoOutputs = await db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.generationWorkflowId, workflowId));
      expect(attemptTwoOutputs).toHaveLength(1);
      expect(attemptTwoOutputs[0]?.generationAttemptId).toBe(attempts[0]?.id);
    } finally {
      await retireAdvertorialConfiguration(configuration);
    }
  });

  it("retries a terminal run as a fresh audited commit and refuses unfaithful retries", async () => {
    const fixture = await baseFixture("advertorial_retry");
    const configuration = await activeAdvertorialConfiguration(fixture, 1);
    try {
      const libraryAsset = await approvedLibraryAsset(fixture, "retry_source");
      const { workflowId } = await commitAdvertorialRequest(fixture, [
        {
          kind: "library_reference",
          assetId: libraryAsset.id,
          purpose: "benchmark_reference",
          selectionMethod: "exact",
        },
        {
          kind: "pasted_text",
          text: "Competitor advertorial notes to emulate in substance.",
          purpose: "supporting_material",
        },
      ]);

      // A queued (non-terminal) run refuses retry.
      await expect(
        retryTextDeliverableGeneration(
          db,
          fixture.auth,
          "advertorial",
          workflowId,
          NOW,
        ),
      ).rejects.toMatchObject({ status: 409 });

      await claimExecution(workflowId, "wrun_db_test_advertorial_retry");
      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "fail-execution",
          sdkRunId: "wrun_db_test_advertorial_retry",
        },
        failureCode: "no_acceptable_candidate",
        now: NOW,
      });

      // Kind and ownership scoping both answer 404.
      await expect(
        retryTextDeliverableGeneration(
          db,
          fixture.auth,
          "creator_brief",
          workflowId,
          NOW,
        ),
      ).rejects.toMatchObject({ status: 404 });
      const stranger = await baseFixture("advertorial_retry_stranger");
      await expect(
        loadTextDeliverableRetrySnapshot(
          db,
          stranger.auth,
          "advertorial",
          workflowId,
        ),
      ).rejects.toMatchObject({ status: 404 });

      const committed = await retryTextDeliverableGeneration(
        db,
        fixture.auth,
        "advertorial",
        workflowId,
        NOW,
      );
      expect(committed.workflowId).not.toBe(workflowId);

      // The fresh run carries the identical persisted brief and re-selected
      // sources, and the original run is untouched.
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
      expect(retried.briefContext).toEqual(original.briefContext);
      expect(retried.productId).toBe(original.productId);
      expect(retried.audienceId).toBe(original.audienceId);
      expect(retried.funnelId).toBe(original.funnelId);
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
        purpose: "benchmark_reference",
        selectionMethod: "exact",
        assetId: libraryAsset.id,
        assetChecksumSha256: libraryAsset.checksumSha256,
      });
      expect(
        retriedSources.find((row) => row.kind === "pasted_text"),
      ).toMatchObject({
        pastedText: "Competitor advertorial notes to emulate in substance.",
      });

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
              deliverableKind: "advertorial",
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
            deliverableKind: "advertorial",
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
        retryTextDeliverableGeneration(
          db,
          fixture.auth,
          "advertorial",
          consumedRun.id,
          NOW,
        ),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await retireAdvertorialConfiguration(configuration);
    }
  });
});
