import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  generatedOutputPathnameSchema,
  generationBriefContextSchema,
  generationOutputContentSchema,
  generationOutputFileIdSchema,
  generationOutputIdSchema,
  type GenerationEvaluation,
  type GenerationUsage,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  modelRouteKeySchema,
} from "~/schemas/generation-config";
import {
  exactCopyHashValueSchema,
  noveltyConceptKeySchema,
} from "~/schemas/novelty";
import { outboxEventIdSchema } from "~/schemas/outbox";
import { workflowStepOperationIdSchema } from "~/schemas/workflow";

import {
  describeErrorChain,
  expectConstraintViolation,
} from "../../../tests/db/constraint-violations";
import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import { getDatabase } from "./client.server";
import type {
  GenerationAttempt,
  GenerationOutput,
  GenerationWorkflow,
  User,
} from "./db.types";
import {
  assets,
  audiences,
  exactCopyCohorts,
  funnels,
  generationAttempts,
  generationExactCopyHashes,
  generationFingerprints,
  generationNoveltyDecisions,
  generationNoveltyReservations,
  generationOutputFileWriteIntents,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationProviderOperations,
  generationSources,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "./schema";

/**
 * The Phase 3 generation domain's constraints, proven against a real
 * Postgres: the current closed 13-state launch space, atomic concept reservation,
 * pgvector fingerprints that cannot lie about their space, immutable
 * decisions and hashes, and the retention/pairing rules the structural suite
 * only reads back as SQL.
 *
 * Every identifier is reserved (`db_test…`) and every row chains to a
 * reserved person, so the sweep — which this suite's afterAll also exercises
 * end to end — can always find it.
 */

const db = getDatabase();

const RESERVED_PREFIX = "db_test";

function reservedId(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

const V1 = configVersionLabelSchema.parse("v1");

/** A syntactically valid checksum of record; the bytes never existed. */
function testChecksum(): ReturnType<typeof sha256ChecksumSchema.parse> {
  return sha256ChecksumSchema.parse(randomUUID().replaceAll("-", "").repeat(2));
}

const advertorialContext = generationBriefContextSchema.parse({
  deliverableKind: "advertorial",
  angle: "the barrier story",
  supportingClaims: [],
  restrictions: [],
});

const creatorBriefContext = generationBriefContextSchema.parse({
  deliverableKind: "creator_brief",
  angle: "morning routine",
  platform: "TikTok",
  targetDurationSeconds: 45,
  deliverableFormat: "vertical video",
  deadlineAt: "2026-09-15T17:00:00.000Z",
  talkingPoints: ["texture up close"],
  requiredShots: [],
  requiredClaims: [],
  prohibitedClaims: [],
  callToAction: "tap the link",
});

const advertorialContent = generationOutputContentSchema.parse({
  deliverableKind: "advertorial",
  headline: "A real headline",
  sections: [{ body: "Actual narrative copy." }],
});

const usage: GenerationUsage = {
  inputTokens: 10,
  outputTokens: 20,
  totalTokens: 30,
};

const passingEvaluation: GenerationEvaluation = {
  qualityScore: 0.8,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

function firstRow<Row>(rows: Row[]): Row {
  const [row] = rows;
  if (row === undefined) throw new Error("expected an inserted row back");
  return row;
}

async function insertUser(label: string): Promise<User> {
  const id = reservedId(label);
  return firstRow(
    await db
      .insert(users)
      .values({ clerkUserId: id, email: `${id}@example.test`.toLowerCase() })
      .returning(),
  );
}

interface GovernedFixture {
  user: User;
  productId: (typeof products.$inferSelect)["id"];
  audienceId: (typeof audiences.$inferSelect)["id"];
  funnelId: (typeof funnels.$inferSelect)["id"];
  policyId: (typeof generationPolicies.$inferSelect)["id"];
  promptVersionId: (typeof promptVersions.$inferSelect)["id"];
  modelRouteVersionId: (typeof modelRouteVersions.$inferSelect)["id"];
  cohortId: (typeof exactCopyCohorts.$inferSelect)["id"];
}

async function insertGovernedFixture(label: string): Promise<GovernedFixture> {
  const user = await insertUser(label);
  const createdByUserId = user.id;

  const product = firstRow(
    await db
      .insert(products)
      .values({ name: reservedId("product"), createdByUserId })
      .returning(),
  );
  const audience = firstRow(
    await db
      .insert(audiences)
      .values({ name: reservedId("audience"), createdByUserId })
      .returning(),
  );
  const funnel = firstRow(
    await db
      .insert(funnels)
      .values({
        name: reservedId("funnel"),
        destination: "Shopify",
        createdByUserId,
      })
      .returning(),
  );
  const policy = firstRow(
    await db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `${RESERVED_PREFIX}.${randomUUID().slice(0, 8)}`,
        ),
        config: {
          attemptBudget: 3,
          novelty: {
            embeddingSpace: {
              model: "text-embedding-x",
              dimensions: 8,
              distanceFunction: "cosine",
              fingerprintSchemaVersion: V1,
            },
            semanticDistanceThreshold: 0.2,
            comparisonFeatures: [],
          },
          quality: { minimumQualityScore: 0.5 },
          retention: {
            outputRetentionDays: 30,
            fingerprintRetentionDays: 180,
            exactCopyProtectionDays: 365,
          },
          budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
          quantity: { maximumItemsPerRequest: 10 },
        },
        createdByUserId,
      })
      .returning(),
  );
  const template = firstRow(
    await db
      .insert(promptTemplates)
      .values({
        deliverableKind: "advertorial",
        name: reservedId("template"),
        status: "retired",
        retiredAt: new Date(),
        createdByUserId,
      })
      .returning(),
  );
  const promptVersion = firstRow(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: V1,
        content: "the exact prompt text",
        status: "active",
        createdByUserId,
      })
      .returning(),
  );
  const route = firstRow(
    await db
      .insert(modelRoutes)
      .values({
        routeKey: modelRouteKeySchema.parse(
          `${RESERVED_PREFIX}_route_${randomUUID().replaceAll("-", "")}`,
        ),
        createdByUserId,
      })
      .returning(),
  );
  const routeVersion = firstRow(
    await db
      .insert(modelRouteVersions)
      .values({
        modelRouteId: route.id,
        versionLabel: V1,
        model: "gpt-test",
        status: "active",
        createdByUserId,
      })
      .returning(),
  );
  const cohort = firstRow(
    await db
      .insert(exactCopyCohorts)
      .values({
        canonicalizerVersion: V1,
        hashAlgorithmVersion: V1,
        keyVersion: configVersionLabelSchema.parse(
          `${RESERVED_PREFIX}.key.${randomUUID().slice(0, 8)}`,
        ),
        status: "superseded",
        createdByUserId,
      })
      .returning(),
  );

  return {
    user,
    productId: product.id,
    audienceId: audience.id,
    funnelId: funnel.id,
    policyId: policy.id,
    promptVersionId: promptVersion.id,
    modelRouteVersionId: routeVersion.id,
    cohortId: cohort.id,
  };
}

type WorkflowOverrides = Partial<typeof generationWorkflows.$inferInsert>;

async function insertWorkflow(
  fixture: GovernedFixture,
  overrides: WorkflowOverrides = {},
): Promise<GenerationWorkflow> {
  return firstRow(
    await db
      .insert(generationWorkflows)
      .values({
        createdByUserId: fixture.user.id,
        deliverableKind: "advertorial",
        productId: fixture.productId,
        audienceId: fixture.audienceId,
        funnelId: fixture.funnelId,
        briefContext: advertorialContext,
        launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
        ...overrides,
      })
      .returning(),
  );
}

async function insertAttempt(
  workflow: GenerationWorkflow,
  attemptNumber: number,
  overrides: Partial<typeof generationAttempts.$inferInsert> = {},
): Promise<GenerationAttempt> {
  return firstRow(
    await db
      .insert(generationAttempts)
      .values({
        generationWorkflowId: workflow.id,
        attemptNumber,
        candidateDirection: { summary: "a direction", keyElements: [] },
        ...overrides,
      })
      .returning(),
  );
}

async function insertOutput(
  fixture: GovernedFixture,
  workflow: GenerationWorkflow,
  attempt: GenerationAttempt,
  overrides: Partial<typeof generationOutputs.$inferInsert> = {},
): Promise<GenerationOutput> {
  return firstRow(
    await db
      .insert(generationOutputs)
      .values({
        generationWorkflowId: workflow.id,
        generationAttemptId: attempt.id,
        versionNumber: 1,
        deliverableKind: "advertorial",
        content: advertorialContent,
        promptVersionId: fixture.promptVersionId,
        modelRouteVersionId: fixture.modelRouteVersionId,
        providerResponseId: reservedId("resp"),
        usage,
        expiresAt: new Date(Date.now() + 86_400_000),
        ...overrides,
      })
      .returning(),
  );
}

afterAll(async () => {
  // The sweep is also this suite's cleanup, which doubles as an end-to-end
  // proof that its dependency ordering really unwinds the Phase 3 domain —
  // lineage leaves first, then children, then governed records, then people.
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("generation_workflows launch state space", () => {
  it("accepts every one of the 13 legal status/binding states", async () => {
    const fixture = await insertGovernedFixture("launch-legal");
    const now = new Date();
    const sdk = (): string => `wrun_${randomUUID()}`;
    const legal: ReadonlyArray<WorkflowOverrides> = [
      { status: "queued", executionBindingKind: "unassigned" },
      {
        status: "queued",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
      },
      { status: "running", executionBindingKind: "owned", sdkRunId: sdk() },
      {
        status: "cancel-requested",
        executionBindingKind: "unassigned",
        cancelRequestedAt: now,
      },
      {
        status: "cancel-requested",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
        cancelRequestedAt: now,
      },
      {
        status: "cancel-requested",
        executionBindingKind: "owned",
        sdkRunId: sdk(),
        cancelRequestedAt: now,
      },
      {
        status: "completed",
        executionBindingKind: "owned",
        sdkRunId: sdk(),
        terminalAt: now,
      },
      {
        status: "failed",
        executionBindingKind: "unassigned",
        failureCode: "launch_delivery_failed",
        terminalAt: now,
      },
      {
        status: "failed",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
        failureCode: "launch_delivery_failed",
        terminalAt: now,
      },
      {
        status: "failed",
        executionBindingKind: "owned",
        sdkRunId: sdk(),
        failureCode: "provider_unavailable",
        terminalAt: now,
      },
      {
        status: "cancelled",
        executionBindingKind: "unassigned",
        cancelRequestedAt: now,
        terminalAt: now,
      },
      {
        status: "cancelled",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
        cancelRequestedAt: now,
        terminalAt: now,
      },
      {
        status: "cancelled",
        executionBindingKind: "owned",
        sdkRunId: sdk(),
        cancelRequestedAt: now,
        terminalAt: now,
      },
    ];

    for (const overrides of legal) {
      const workflow = await insertWorkflow(fixture, overrides);
      expect(workflow.status).toBe(overrides.status);
    }
  });

  it("rejects every status/binding combination outside the closed space", async () => {
    const fixture = await insertGovernedFixture("launch-illegal");
    const now = new Date();
    const sdk = (): string => `wrun_${randomUUID()}`;
    const illegal: ReadonlyArray<WorkflowOverrides> = [
      { status: "queued", executionBindingKind: "owned", sdkRunId: sdk() },
      { status: "running", executionBindingKind: "unassigned" },
      {
        status: "running",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
      },
      {
        status: "completed",
        executionBindingKind: "unassigned",
        terminalAt: now,
      },
      {
        status: "completed",
        executionBindingKind: "acknowledged",
        sdkRunId: sdk(),
        terminalAt: now,
      },
    ];

    for (const overrides of illegal) {
      await expectConstraintViolation(
        () => insertWorkflow(fixture, overrides),
        "generation_workflows_launch_state_check",
      );
    }
  });

  it("binds the physical run id to the binding kind", async () => {
    const fixture = await insertGovernedFixture("launch-sdk");

    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          status: "queued",
          executionBindingKind: "unassigned",
          sdkRunId: `wrun_${randomUUID()}`,
        }),
      "generation_workflows_sdk_run_id_check",
    );
    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          status: "queued",
          executionBindingKind: "acknowledged",
        }),
      "generation_workflows_sdk_run_id_check",
    );
  });

  it("refuses cancellation facts outside cancellation states, and requires them inside", async () => {
    const fixture = await insertGovernedFixture("launch-cancel");

    await expectConstraintViolation(
      () => insertWorkflow(fixture, { cancelRequestedAt: new Date() }),
      "generation_workflows_cancel_state_check",
    );
    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          status: "cancel-requested",
          executionBindingKind: "unassigned",
        }),
      "generation_workflows_cancel_state_check",
    );
  });

  it("requires a failure to say why and a terminal state to say when", async () => {
    const fixture = await insertGovernedFixture("launch-failure");

    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          status: "failed",
          executionBindingKind: "owned",
          sdkRunId: `wrun_${randomUUID()}`,
          terminalAt: new Date(),
        }),
      "generation_workflows_failure_check",
    );
    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          status: "completed",
          executionBindingKind: "owned",
          sdkRunId: `wrun_${randomUUID()}`,
        }),
      "generation_workflows_terminal_check",
    );
  });

  it("launches at most one logical workflow per outbox event", async () => {
    const fixture = await insertGovernedFixture("launch-unique");
    const launchOutboxEventId = outboxEventIdSchema.parse(randomUUID());

    await insertWorkflow(fixture, { launchOutboxEventId });
    await expectConstraintViolation(
      () => insertWorkflow(fixture, { launchOutboxEventId }),
      "uq_generation_workflows_launch_event",
    );
  });

  it("requires the creator-brief deadline and refuses it elsewhere", async () => {
    const fixture = await insertGovernedFixture("launch-deadline");

    const creatorWorkflow = await insertWorkflow(fixture, {
      deliverableKind: "creator_brief",
      briefContext: creatorBriefContext,
      creatorBriefDeadlineAt: new Date("2026-09-15T17:00:00.000Z"),
    });
    expect(creatorWorkflow.creatorBriefDeadlineAt).not.toBeNull();

    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          deliverableKind: "creator_brief",
          briefContext: creatorBriefContext,
        }),
      "generation_workflows_deadline_check",
    );
    await expectConstraintViolation(
      () => insertWorkflow(fixture, { creatorBriefDeadlineAt: new Date() }),
      "generation_workflows_deadline_check",
    );
  });

  it("holds the context document to the deliverable kind column", async () => {
    const fixture = await insertGovernedFixture("launch-brief-kind");

    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          deliverableKind: "creator_brief",
          briefContext: advertorialContext,
          creatorBriefDeadlineAt: new Date(),
        }),
      "generation_workflows_brief_kind_check",
    );
  });
});

describe("generation_sources", () => {
  it("ties asset identity and exact bytes to asset-backed kinds only", async () => {
    const fixture = await insertGovernedFixture("sources");
    const workflow = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(generationSources).values({
          generationWorkflowId: workflow.id,
          kind: "library_reference",
          purpose: "benchmark_reference",
        }),
      "generation_sources_asset_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(generationSources).values({
          generationWorkflowId: workflow.id,
          kind: "pasted_text",
          purpose: "benchmark_reference",
        }),
      "generation_sources_pasted_text_check",
    );
  });

  it("accepts bounded pasted text and refuses it a semantic provenance", async () => {
    const fixture = await insertGovernedFixture("sources-pasted");
    const workflow = await insertWorkflow(fixture);

    const source = firstRow(
      await db
        .insert(generationSources)
        .values({
          generationWorkflowId: workflow.id,
          kind: "pasted_text",
          purpose: "benchmark_reference",
          pastedText: "A pasted competitor advertorial.",
        })
        .returning(),
    );
    expect(source.selectionMethod).toBe("exact");

    await expectConstraintViolation(
      () =>
        db.insert(generationSources).values({
          generationWorkflowId: workflow.id,
          kind: "pasted_text",
          purpose: "benchmark_reference",
          pastedText: "another paste",
          selectionMethod: "semantic_search",
        }),
      "generation_sources_semantic_library_check",
    );
  });
});

describe("generation_attempts", () => {
  it("numbers attempts uniquely inside one workflow", async () => {
    const fixture = await insertGovernedFixture("attempts-unique");
    const workflow = await insertWorkflow(fixture);
    await insertAttempt(workflow, 1);

    await expectConstraintViolation(
      () => insertAttempt(workflow, 1),
      "uq_generation_attempts_number",
    );
  });

  it("refuses acceptance without judgment and failure without a reason", async () => {
    const fixture = await insertGovernedFixture("attempts-terminal");
    const workflow = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () => insertAttempt(workflow, 2, { status: "accepted" }),
      "generation_attempts_accepted_evaluation_check",
    );
    await expectConstraintViolation(
      () => insertAttempt(workflow, 3, { status: "failed" }),
      "generation_attempts_failure_check",
    );

    const accepted = await insertAttempt(workflow, 4, {
      status: "accepted",
      evaluation: passingEvaluation,
    });
    expect(accepted.evaluation?.qualityFloorPassed).toBe(true);
  });
});

describe("generation_novelty_reservations", () => {
  it("gives one winner when two executions race one cycle's concept", async () => {
    const fixture = await insertGovernedFixture("reservation-race");
    const workflow = await insertWorkflow(fixture);
    const attemptA = await insertAttempt(workflow, 1);
    const attemptB = await insertAttempt(workflow, 2);
    const conceptKey = noveltyConceptKeySchema.parse(reservedId("concept"));

    const results = await Promise.allSettled([
      db.insert(generationNoveltyReservations).values({
        generationWorkflowId: workflow.id,
        generationAttemptId: attemptA.id,
        conceptKey,
      }),
      db.insert(generationNoveltyReservations).values({
        generationWorkflowId: workflow.id,
        generationAttemptId: attemptB.id,
        conceptKey,
      }),
    ]);

    const winners = results.filter((result) => result.status === "fulfilled");
    const losers = results.filter((result) => result.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const [loser] = losers;
    if (loser?.status !== "rejected") throw new Error("expected a loser");
    expect(describeErrorChain(loser.reason)).toContain(
      "uq_generation_novelty_reservations_concept",
    );
  });

  it("pairs release with its timestamp", async () => {
    const fixture = await insertGovernedFixture("reservation-release");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);

    await expectConstraintViolation(
      () =>
        db.insert(generationNoveltyReservations).values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          conceptKey: noveltyConceptKeySchema.parse(reservedId("released")),
          status: "released",
        }),
      "generation_novelty_reservations_released_check",
    );
  });
});

describe("generation_fingerprints", () => {
  it("stores and reads back a vector in the space the row claims", async () => {
    const fixture = await insertGovernedFixture("fingerprint-roundtrip");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);

    const fingerprint = firstRow(
      await db
        .insert(generationFingerprints)
        .values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          subject: "candidate_direction",
          embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
          embeddingModel: "text-embedding-x",
          embeddingDimensions: 8,
          distanceFunction: "cosine",
          fingerprintSchemaVersion: V1,
          generationPolicyId: fixture.policyId,
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning(),
    );

    const readBack = firstRow(
      await db
        .select()
        .from(generationFingerprints)
        .where(eq(generationFingerprints.id, fingerprint.id)),
    );
    expect([...readBack.embedding]).toHaveLength(8);
    expect(readBack.embedding[0]).toBeCloseTo(0.1);
  });

  it("rejects a vector that does not occupy the claimed dimensions", async () => {
    const fixture = await insertGovernedFixture("fingerprint-dims");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);

    await expectConstraintViolation(
      () =>
        db.insert(generationFingerprints).values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          subject: "candidate_direction",
          embedding: [0.1, 0.2, 0.3],
          embeddingModel: "text-embedding-x",
          embeddingDimensions: 8,
          distanceFunction: "cosine",
          fingerprintSchemaVersion: V1,
          generationPolicyId: fixture.policyId,
          expiresAt: new Date(Date.now() + 86_400_000),
        }),
      "generation_fingerprints_dimensions_check",
    );
  });

  it("is immutable through the application path", async () => {
    const fixture = await insertGovernedFixture("fingerprint-immutable");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const fingerprint = firstRow(
      await db
        .insert(generationFingerprints)
        .values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          subject: "output",
          embedding: [1, 0, 0, 0, 0, 0, 0, 0],
          embeddingModel: "text-embedding-x",
          embeddingDimensions: 8,
          distanceFunction: "cosine",
          fingerprintSchemaVersion: V1,
          generationPolicyId: fixture.policyId,
          expiresAt: new Date(Date.now() + 86_400_000),
        })
        .returning(),
    );

    await expectConstraintViolation(
      () =>
        db
          .update(generationFingerprints)
          .set({ embeddingModel: "another-model" })
          .where(eq(generationFingerprints.id, fingerprint.id)),
      "generation_fingerprints_immutable_check",
    );
  });
});

describe("generation_novelty_decisions", () => {
  it("records one immutable decision per attempt and stage", async () => {
    const fixture = await insertGovernedFixture("decision");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);

    const decision = firstRow(
      await db
        .insert(generationNoveltyDecisions)
        .values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          stage: "candidate_direction",
          outcome: "novel",
          generationPolicyId: fixture.policyId,
          evidence: { nearestMatches: [], exactCopyComparisons: [], notes: [] },
        })
        .returning(),
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationNoveltyDecisions).values({
          generationWorkflowId: workflow.id,
          generationAttemptId: attempt.id,
          stage: "candidate_direction",
          outcome: "failed_unknown",
          generationPolicyId: fixture.policyId,
          evidence: { nearestMatches: [], exactCopyComparisons: [], notes: [] },
        }),
      "uq_generation_novelty_decisions_stage",
    );
    await expectConstraintViolation(
      () =>
        db
          .update(generationNoveltyDecisions)
          .set({ outcome: "failed_unknown" })
          .where(eq(generationNoveltyDecisions.id, decision.id)),
      "generation_novelty_decisions_immutable_check",
    );
  });
});

describe("generation_outputs", () => {
  it("records expiry intent on exactly the temporary outputs", async () => {
    const fixture = await insertGovernedFixture("output-retention");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);

    await expectConstraintViolation(
      () => insertOutput(fixture, workflow, attempt, { expiresAt: null }),
      "generation_outputs_retention_expiry_check",
    );
  });

  it("stores one output per attempt and one per provider response", async () => {
    const fixture = await insertGovernedFixture("output-unique");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const output = await insertOutput(fixture, workflow, attempt);

    await expectConstraintViolation(
      () => insertOutput(fixture, workflow, attempt, { versionNumber: 2 }),
      "uq_generation_outputs_attempt",
    );

    const secondAttempt = await insertAttempt(workflow, 2);
    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, secondAttempt, {
          versionNumber: 2,
          providerResponseId: output.providerResponseId,
        }),
      "uq_generation_outputs_provider_response",
    );
  });

  it("holds the content document to the deliverable kind column", async () => {
    const fixture = await insertGovernedFixture("output-kind");
    const workflow = await insertWorkflow(fixture, {
      deliverableKind: "creator_brief",
      briefContext: creatorBriefContext,
      creatorBriefDeadlineAt: new Date(),
    });
    const attempt = await insertAttempt(workflow, 1);

    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, attempt, {
          deliverableKind: "creator_brief",
        }),
      "generation_outputs_content_kind_check",
    );
  });
});

describe("generation_output_files", () => {
  it("pins every file to its own output's generated prefix", async () => {
    const fixture = await insertGovernedFixture("files");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const output = await insertOutput(fixture, workflow, attempt);
    const fileId = randomUUID();

    await expectConstraintViolation(
      () =>
        db.insert(generationOutputFiles).values({
          id: generationOutputFileIdSchema.parse(fileId),
          generationOutputId: output.id,
          generationWorkflowId: workflow.id,
          kind: "image",
          pathname: generatedOutputPathnameSchema.parse(
            `generated/${randomUUID()}/${output.id}/${fileId}.png`,
          ),
          contentType: "image/png",
          pixelWidth: 1024,
          pixelHeight: 1024,
          sizeInBytes: 2_048,
          checksumSha256: testChecksum(),
        }),
      "generation_output_files_pathname_check",
    );
  });

  it("refuses a file whose workflow is not its output's workflow", async () => {
    const fixture = await insertGovernedFixture("files-cross");
    const workflow = await insertWorkflow(fixture);
    const otherWorkflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const output = await insertOutput(fixture, workflow, attempt);
    const fileId = randomUUID();

    await expectConstraintViolation(
      () =>
        db.insert(generationOutputFiles).values({
          id: generationOutputFileIdSchema.parse(fileId),
          generationOutputId: output.id,
          generationWorkflowId: otherWorkflow.id,
          kind: "image",
          pathname: generatedOutputPathnameSchema.parse(
            `generated/${otherWorkflow.id}/${output.id}/${fileId}.png`,
          ),
          contentType: "image/png",
          pixelWidth: 1024,
          pixelHeight: 1024,
          sizeInBytes: 2_048,
          checksumSha256: testChecksum(),
        }),
      "fk_generation_output_files_output",
    );
  });

  it("stores a valid generated image at its server-generated pathname", async () => {
    const fixture = await insertGovernedFixture("files-valid");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const output = await insertOutput(fixture, workflow, attempt);
    const fileId = randomUUID();

    const file = firstRow(
      await db
        .insert(generationOutputFiles)
        .values({
          id: generationOutputFileIdSchema.parse(fileId),
          generationOutputId: output.id,
          generationWorkflowId: workflow.id,
          kind: "image",
          itemIndex: 0,
          pathname: generatedOutputPathnameSchema.parse(
            `generated/${workflow.id}/${output.id}/${fileId}.png`,
          ),
          contentType: "image/png",
          pixelWidth: 1024,
          pixelHeight: 1024,
          sizeInBytes: 2_048,
          checksumSha256: testChecksum(),
        })
        .returning(),
    );
    expect(file.pathname.startsWith(`generated/${workflow.id}/`)).toBe(true);
  });
});

describe("generation_output_file_write_intents", () => {
  it("refuses an attempt owned by a different workflow", async () => {
    const fixture = await insertGovernedFixture("write-intent-cross");
    const workflow = await insertWorkflow(fixture);
    const otherWorkflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const fileId = generationOutputFileIdSchema.parse(randomUUID());
    const outputId = generationOutputIdSchema.parse(randomUUID());

    await expectConstraintViolation(
      () =>
        db.insert(generationOutputFileWriteIntents).values({
          id: fileId,
          generationOutputId: outputId,
          generationWorkflowId: otherWorkflow.id,
          generationAttemptId: attempt.id,
          itemIndex: 0,
          pathname: generatedOutputPathnameSchema.parse(
            `generated/${otherWorkflow.id}/${outputId}/${fileId}.png`,
          ),
          contentType: "image/png",
          pixelWidth: 1024,
          pixelHeight: 1024,
          sizeInBytes: 2_048,
          checksumSha256: testChecksum(),
          expiresAt: new Date(Date.now() + 86_400_000),
        }),
      "fk_generation_output_file_write_intents_attempt_workflow",
    );
  });
});

describe("generation_exact_copy_hashes", () => {
  it("stores one hash per output per cohort and never mutates it", async () => {
    const fixture = await insertGovernedFixture("hashes");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow, 1);
    const output = await insertOutput(fixture, workflow, attempt);
    const hashValue = exactCopyHashValueSchema.parse("ab".repeat(32));

    const hash = firstRow(
      await db
        .insert(generationExactCopyHashes)
        .values({
          exactCopyCohortId: fixture.cohortId,
          generationOutputId: output.id,
          hashValue,
          generationPolicyId: fixture.policyId,
          protectedUntil: new Date(Date.now() + 86_400_000),
        })
        .returning(),
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationExactCopyHashes).values({
          exactCopyCohortId: fixture.cohortId,
          generationOutputId: output.id,
          hashValue,
          generationPolicyId: fixture.policyId,
          protectedUntil: new Date(Date.now() + 86_400_000),
        }),
      "uq_generation_exact_copy_hashes_owner",
    );
    await expectConstraintViolation(
      () =>
        db
          .update(generationExactCopyHashes)
          .set({ protectedUntil: new Date() })
          .where(eq(generationExactCopyHashes.id, hash.id)),
      "generation_exact_copy_hashes_immutable_check",
    );
  });
});

describe("generation_provider_operations", () => {
  it("persists one operation per deterministic step identity", async () => {
    const fixture = await insertGovernedFixture("operations");
    const workflow = await insertWorkflow(fixture);
    const operationId = workflowStepOperationIdSchema.parse(
      `workflow-step:v1:outbox:${randomUUID()}:generate`,
    );

    await db.insert(generationProviderOperations).values({
      generationWorkflowId: workflow.id,
      operationId,
      kind: "text_generation",
      modelRouteVersionId: fixture.modelRouteVersionId,
      executionAuthorityHash: sha256ChecksumSchema.parse("ab".repeat(32)),
    });
    await expectConstraintViolation(
      () =>
        db.insert(generationProviderOperations).values({
          generationWorkflowId: workflow.id,
          operationId,
          kind: "text_generation",
          modelRouteVersionId: fixture.modelRouteVersionId,
          executionAuthorityHash: sha256ChecksumSchema.parse("ab".repeat(32)),
        }),
      "uq_generation_provider_operations_operation_id",
    );
  });

  it("requires a success to carry its response and usage", async () => {
    const fixture = await insertGovernedFixture("operations-success");
    const workflow = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(generationProviderOperations).values({
          generationWorkflowId: workflow.id,
          operationId: workflowStepOperationIdSchema.parse(
            `workflow-step:v1:outbox:${randomUUID()}:generate`,
          ),
          kind: "text_generation",
          status: "succeeded",
          providerResponseId: reservedId("resp"),
          modelRouteVersionId: fixture.modelRouteVersionId,
          executionAuthorityHash: sha256ChecksumSchema.parse("cd".repeat(32)),
        }),
      "generation_provider_operations_success_check",
    );
  });
});

describe("governed configuration", () => {
  it("holds one template to at most one active prompt version", async () => {
    const fixture = await insertGovernedFixture("active-version");
    const template = firstRow(
      await db
        .insert(promptTemplates)
        .values({
          deliverableKind: "tof_ad",
          name: reservedId("template"),
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(promptVersions).values({
      promptTemplateId: template.id,
      versionLabel: V1,
      content: "v1 text",
      status: "active",
      createdByUserId: fixture.user.id,
    });

    await expectConstraintViolation(
      () =>
        db.insert(promptVersions).values({
          promptTemplateId: template.id,
          versionLabel: configVersionLabelSchema.parse("v2"),
          content: "v2 text",
          status: "active",
          createdByUserId: fixture.user.id,
        }),
      "uq_prompt_versions_active",
    );
  });

  it("holds the registry to one current exact-copy cohort", async () => {
    const fixture = await insertGovernedFixture("current-cohort");
    const insertCurrentCohort = (): PromiseLike<unknown> =>
      db.insert(exactCopyCohorts).values({
        canonicalizerVersion: V1,
        hashAlgorithmVersion: V1,
        keyVersion: configVersionLabelSchema.parse(
          `${RESERVED_PREFIX}.cur.${randomUUID().slice(0, 8)}`,
        ),
        status: "current",
        createdByUserId: fixture.user.id,
      });

    const results = await Promise.allSettled([
      insertCurrentCohort(),
      insertCurrentCohort(),
    ]);
    const failures = results.filter((result) => result.status === "rejected");

    // The development database may already hold a real current cohort, so
    // this asserts the ceiling rather than who owns it: at most one of these
    // two inserts can have won, and every failure names the partial index.
    expect(failures.length).toBeGreaterThanOrEqual(1);
    for (const failure of failures) {
      if (failure.status !== "rejected") continue;
      expect(describeErrorChain(failure.reason)).toContain(
        "uq_exact_copy_cohorts_current",
      );
    }
  });
});

describe("assets workflow_input exclusion", () => {
  it("refuses a workflow input any standing with the Library", async () => {
    const user = await insertUser("workflow-input");

    await expectConstraintViolation(
      () =>
        db.insert(assets).values({
          createdByUserId: user.id,
          purpose: "workflow_input",
          originalFilename: "reference.png",
          contentType: "image/png",
          referenceStatus: "candidate",
          processingStatus: "ready",
          checksumSha256: testChecksum(),
        }),
      "assets_workflow_input_reference_check",
    );

    const accepted = firstRow(
      await db
        .insert(assets)
        .values({
          createdByUserId: user.id,
          purpose: "workflow_input",
          originalFilename: "reference.png",
          contentType: "image/png",
        })
        .returning(),
    );
    expect(accepted.referenceStatus).toBe("none");
    expect(accepted.retentionClass).toBe("temporary");
  });
});
