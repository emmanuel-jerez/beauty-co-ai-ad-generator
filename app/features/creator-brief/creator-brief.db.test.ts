import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { z } from "zod";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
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
import type {
  BlobGateway,
  GeneratedBlobGateway,
} from "~/lib/storage/storage.types";
import {
  generationRequestSubmissionSchema,
  type GenerationEvaluation,
  type GenerationUsage,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
  modelRouteKeySchema,
  type ModelRouteKey,
  type ModelRouteParameters,
} from "~/schemas/generation-config";

import { parseCreatorBriefForm } from "./creator-brief-form";
import { CREATOR_BRIEF_PROMPT_POLICY } from "./creator-brief-prompt-policy";
import { retryTextDeliverableGeneration } from "~/features/text-deliverables/retry.server";

const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const V1 = configVersionLabelSchema.parse("v1");
const NOW = new Date("2026-08-31T20:00:00.000Z");
const DEADLINE_ISO = "2026-09-20T09:00:00.000Z";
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
  claimsFindings: ["Scripts a prohibited treatment outcome."],
};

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

interface CreatorBriefConfiguration {
  readonly policy: typeof generationPolicies.$inferSelect;
  readonly template: typeof promptTemplates.$inferSelect;
  readonly promptVersion: typeof promptVersions.$inferSelect;
  readonly textRouteVersion: typeof modelRouteVersions.$inferSelect;
  readonly embeddingRouteVersion: typeof modelRouteVersions.$inferSelect;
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

/** Provision the governed records the kernel resolves, from the feature's own
 * versioned prompt policy — the same content an admin provisions through the
 * configuration surface. */
async function activeCreatorBriefConfiguration(
  fixture: BaseFixture,
): Promise<CreatorBriefConfiguration> {
  const policy = first(
    await db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        config: generationPolicyConfigSchema.parse({
          attemptBudget: 1,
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
        }),
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const template = first(
    await db
      .insert(promptTemplates)
      .values({
        deliverableKind: CREATOR_BRIEF_PROMPT_POLICY.deliverableKind,
        name: reserved("creator_brief_prompt"),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const promptVersion = first(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: CREATOR_BRIEF_PROMPT_POLICY.versionLabel,
        content: CREATOR_BRIEF_PROMPT_POLICY.content,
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
  const existingCohort = await db
    .select()
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"))
    .limit(1);
  if (existingCohort[0] === undefined) {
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
  };
}

async function retireCreatorBriefConfiguration(
  configuration: CreatorBriefConfiguration,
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

function requireOperationSignal(signal: AbortSignal | undefined): AbortSignal {
  if (signal === undefined) {
    throw new Error("generation external operation requires a deadline signal");
  }
  return signal;
}

const unusedBlob = {
  async issueUploadToken() {
    throw new Error("creator-brief DB test did not expect an upload token");
  },
  async createReadGrant() {
    throw new Error("creator-brief DB test did not expect a read grant");
  },
  async head() {
    throw new Error("creator-brief DB test did not expect Blob metadata");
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
  ): Promise<Uint8Array> {
    requireOperationSignal(signal);
    throw new Error("creator-brief DB test did not expect source bytes");
  },
  async writeBytes() {},
  async writeGeneratedBytes() {
    throw new Error("creator-brief generation must not write binaries");
  },
} satisfies BlobGateway & GeneratedBlobGateway;

const exactCopyKeys = {
  resolve: (version: string) =>
    version === V1 ? Uint8Array.from({ length: 32 }, () => 9) : undefined,
};

const CREATOR_BRIEF_OUTPUT = {
  deliverableKind: "creator_brief",
  overview: "Shoot a morning reset video for Instagram.",
  talkingPoints: ["Open on the morning problem"],
  shotList: [
    { description: "Close-up of the texture", notes: "Natural window light" },
  ],
  script: "Beat one: the 6am mirror moment.",
  callToAction: "Tap the link",
  claimsToInclude: ["Supports the skin barrier"],
  claimsToAvoid: ["Cures eczema"],
};

class ScriptedCreatorBriefProvider implements OpenAIGenerationGateway {
  constructor(private readonly evaluation: GenerationEvaluation) {}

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
    const raw: unknown =
      input.outputName === "generation_candidate_direction"
        ? {
            summary: "A first-person morning reset story",
            keyElements: ["morning"],
          }
        : input.outputName === "generation_output"
          ? CREATOR_BRIEF_OUTPUT
          : this.evaluation;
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
    return {
      responseId: `embedding:${input.operationId}`,
      embedding: [1, 0],
      usage: USAGE,
    };
  }

  async image(): Promise<never> {
    throw new Error("creator-brief generation must not call the image lane");
  }
}

function creatorBriefForm(): FormData {
  const form = new FormData();
  form.set("angle", "Morning routine reset");
  form.set("platform", "Instagram");
  form.set("targetDurationSeconds", "45");
  form.set("deliverableFormat", "Vertical video");
  form.set("deadlineAt", DEADLINE_ISO);
  form.set(
    "talkingPoints",
    "Open on the morning problem\nShow the two-step routine",
  );
  form.set("requiredShots", "Close-up of the texture");
  form.set("requiredClaims", "Supports the skin barrier");
  form.set("prohibitedClaims", "Cures eczema");
  form.set("callToAction", "Tap the link");
  return form;
}

async function committedCreatorBriefRun(fixture: BaseFixture): Promise<{
  readonly workflowId: (typeof generationWorkflows.$inferSelect)["id"];
  readonly launchEventId: (typeof generationWorkflows.$inferSelect)["launchOutboxEventId"];
}> {
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    generationRequestSubmissionSchema.parse({
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext: parseCreatorBriefForm(creatorBriefForm()),
      sources: [
        {
          kind: "pasted_text",
          text: "Creator reference notes.",
          purpose: "supporting_material",
        },
      ],
    }),
    NOW,
  );
  return {
    workflowId: committed.workflowId,
    launchEventId: committed.launchOutboxEventId,
  };
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("creator-brief vertical slice against Postgres", () => {
  it("persists the structured deadline and full provenance for an accepted brief", async () => {
    const fixture = await baseFixture("creator_brief_slice");
    const configuration = await activeCreatorBriefConfiguration(fixture);
    try {
      const { workflowId, launchEventId } =
        await committedCreatorBriefRun(fixture);

      // §7.3: the deadline is workflow metadata in its own column, mirrored
      // from the validated structured context — never prompt-only prose.
      const workflowRow = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, workflowId)),
      );
      expect(workflowRow.deliverableKind).toBe("creator_brief");
      expect(workflowRow.creatorBriefDeadlineAt?.toISOString()).toBe(
        DEADLINE_ISO,
      );
      expect(workflowRow.briefContext).toMatchObject({
        deliverableKind: "creator_brief",
        deadlineAt: DEADLINE_ISO,
        platform: "Instagram",
        targetDurationSeconds: 45,
      });

      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "claim-execution",
          sdkRunId: "wrun_db_test_creator_brief",
        },
        now: NOW,
      });
      const result = await runGenerationKernel({
        db,
        blob: unusedBlob,
        exactCopyKeys,
        workflowId,
        launchId: logicalWorkflowLaunchId(launchEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider: new ScriptedCreatorBriefProvider(PASSING_EVALUATION),
      });
      expect(result.status).toBe("completed");
      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_db_test_creator_brief",
        },
        now: NOW,
      });

      const output = first(
        await db
          .select()
          .from(generationOutputs)
          .where(eq(generationOutputs.generationWorkflowId, workflowId)),
      );
      expect(output).toMatchObject({
        versionNumber: 1,
        deliverableKind: "creator_brief",
        content: CREATOR_BRIEF_OUTPUT,
        promptVersionId: configuration.promptVersion.id,
        modelRouteVersionId: configuration.textRouteVersion.id,
        usage: USAGE,
        retentionClass: "temporary",
      });
      expect(output.providerResponseId).toMatch(/^resp_generation_output_/u);
      expect(output.expiresAt?.toISOString()).toBe("2026-09-30T20:00:00.000Z");

      const readModel = await loadGenerationWorkflow(
        db,
        unusedBlob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.workflow.status).toBe("completed");
      expect(readModel.outputs).toHaveLength(1);
      expect(readModel.sources).toEqual([
        expect.objectContaining({
          kind: "pasted_text",
          purpose: "supporting_material",
        }),
      ]);
    } finally {
      await retireCreatorBriefConfiguration(configuration);
    }
  });

  it("fails closed on a prohibited claim, keeps the evidence, and retries as a fresh audited run", async () => {
    const fixture = await baseFixture("creator_brief_claims");
    const configuration = await activeCreatorBriefConfiguration(fixture);
    try {
      const { workflowId, launchEventId } =
        await committedCreatorBriefRun(fixture);
      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "claim-execution",
          sdkRunId: "wrun_db_test_creator_brief_claims",
        },
        now: NOW,
      });
      const result = await runGenerationKernel({
        db,
        blob: unusedBlob,
        exactCopyKeys,
        workflowId,
        launchId: logicalWorkflowLaunchId(launchEventId),
        now: NOW,
        operationBoundary: OPERATION_BOUNDARY,
        provider: new ScriptedCreatorBriefProvider(CLAIMS_FAILING_EVALUATION),
      });
      expect(result).toMatchObject({
        status: "failed",
        failureCode: "no_acceptable_candidate",
      });
      await applyGenerationLaunchEvent(db, {
        workflowId,
        event: {
          type: "fail-execution",
          sdkRunId: "wrun_db_test_creator_brief_claims",
        },
        failureCode: "no_acceptable_candidate",
        now: NOW,
      });

      // The rejection and its authored claims findings stay durable, and the
      // failed run publishes no output.
      const attempt = first(
        await db
          .select()
          .from(generationAttempts)
          .where(eq(generationAttempts.generationWorkflowId, workflowId)),
      );
      expect(attempt.status).toBe("rejected");
      expect(attempt.evaluation).toMatchObject({
        claimsCompliancePassed: false,
        claimsFindings: ["Scripts a prohibited treatment outcome."],
      });
      const readModel = await loadGenerationWorkflow(
        db,
        unusedBlob,
        fixture.auth,
        workflowId,
        NOW,
      );
      expect(readModel.workflow.status).toBe("failed");
      expect(readModel.workflow.failureCode).toBe("no_acceptable_candidate");
      expect(readModel.outputs).toHaveLength(0);

      // Retry stays kind-scoped and mirrors the structured deadline onto the
      // fresh run.
      await expect(
        retryTextDeliverableGeneration(
          db,
          fixture.auth,
          "advertorial",
          workflowId,
          NOW,
        ),
      ).rejects.toMatchObject({ status: 404 });
      const committed = await retryTextDeliverableGeneration(
        db,
        fixture.auth,
        "creator_brief",
        workflowId,
        NOW,
      );
      const retried = first(
        await db
          .select()
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, committed.workflowId)),
      );
      expect(retried.status).toBe("queued");
      expect(retried.creatorBriefDeadlineAt?.toISOString()).toBe(DEADLINE_ISO);
      expect(retried.briefContext).toEqual(
        first(
          await db
            .select({ briefContext: generationWorkflows.briefContext })
            .from(generationWorkflows)
            .where(eq(generationWorkflows.id, workflowId)),
        ).briefContext,
      );
      const retriedSources = await db
        .select()
        .from(generationSources)
        .where(
          eq(generationSources.generationWorkflowId, committed.workflowId),
        );
      expect(retriedSources).toEqual([
        expect.objectContaining({
          kind: "pasted_text",
          pastedText: "Creator reference notes.",
          purpose: "supporting_material",
        }),
      ]);
    } finally {
      await retireCreatorBriefConfiguration(configuration);
    }
  });
});
