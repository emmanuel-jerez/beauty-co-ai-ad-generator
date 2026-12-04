import { randomUUID } from "node:crypto";

import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import type {
  GenerationAttempt,
  GenerationOutput,
  GenerationPolicy,
  GenerationWorkflow,
  User,
} from "~/lib/db/db.types";
import {
  audiences,
  exactCopyCohorts,
  funnels,
  generationAttempts,
  generationExactCopyHashes,
  generationFingerprints,
  generationNoveltyDecisions,
  generationNoveltyReservations,
  generationOutputs,
  generationPolicies,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "~/lib/db/schema";
import {
  generationBriefContextSchema,
  generationOutputContentSchema,
  generationOutputIdSchema,
  type GenerationCandidateDirection,
  type GenerationEvaluation,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  modelRouteKeySchema,
  promptVersionIdSchema,
  type EmbeddingDistanceFunction,
  type EmbeddingSpace,
  type GenerationPolicyConfig,
  type ModelRouteKey,
} from "~/schemas/generation-config";
import {
  exactCopyHashValueSchema,
  type ExactCopyCohortId,
} from "~/schemas/novelty";
import { outboxEventIdSchema } from "~/schemas/outbox";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import { createNoveltyConceptKey } from "./concept-key.server";
import {
  DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
  canonicalizeExactCopyMaterialV1,
} from "./exact-copy.server";
import { createNoveltyService } from "./novelty.server";
import type {
  ExactCopyImplementationRegistry,
  NoveltyJudgeResult,
  NoveltyService,
} from "./novelty.types";

const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const V1 = configVersionLabelSchema.parse("v1");

const context = generationBriefContextSchema.parse({
  deliverableKind: "advertorial",
  angle: "the barrier story",
  supportingClaims: [],
  restrictions: [],
});
const outputContent = generationOutputContentSchema.parse({
  deliverableKind: "advertorial",
  headline: "A barrier story",
  sections: [{ body: "Actual narrative copy." }],
});
const passingEvaluation: GenerationEvaluation = {
  qualityScore: 0.85,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

interface Fixture {
  readonly user: User;
  readonly workflow: GenerationWorkflow;
  readonly policy: GenerationPolicy;
  readonly promptVersionId: (typeof promptVersions.$inferSelect)["id"];
  readonly modelRouteVersionId: (typeof modelRouteVersions.$inferSelect)["id"];
  readonly embeddingSpace: EmbeddingSpace;
}

function reservedId(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

function firstRow<Row>(rows: Row[]): Row {
  const row = rows[0];
  if (row === undefined) throw new Error("expected an inserted row");
  return row;
}

function policyConfig(
  distanceFunction: EmbeddingDistanceFunction = "cosine",
  judgeModelRouteKey?: ModelRouteKey,
): GenerationPolicyConfig {
  return {
    attemptBudget: 3,
    novelty: {
      embeddingSpace: {
        model: "embedding-test",
        dimensions: 2,
        distanceFunction,
        fingerprintSchemaVersion: V1,
      },
      semanticDistanceThreshold: 0.2,
      comparisonFeatures: ["angle", "hook"],
      ...(judgeModelRouteKey === undefined ? {} : { judgeModelRouteKey }),
    },
    quality: { minimumQualityScore: 0.7 },
    retention: {
      outputRetentionDays: 30,
      fingerprintRetentionDays: 180,
      exactCopyProtectionDays: 365,
    },
    budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
    quantity: { maximumItemsPerRequest: 10 },
  };
}

async function insertFixture(
  label: string,
  distanceFunction: EmbeddingDistanceFunction = "cosine",
  judgeModelRouteKey?: ModelRouteKey,
): Promise<Fixture> {
  const clerkId = reservedId(label);
  const user = firstRow(
    await db
      .insert(users)
      .values({ clerkUserId: clerkId, email: `${clerkId}@example.test` })
      .returning(),
  );
  const config = policyConfig(distanceFunction, judgeModelRouteKey);
  const [
    productRows,
    audienceRows,
    funnelRows,
    policyRows,
    templateRows,
    routeRows,
  ] = await Promise.all([
    db
      .insert(products)
      .values({ name: reservedId("product"), createdByUserId: user.id })
      .returning(),
    db
      .insert(audiences)
      .values({ name: reservedId("audience"), createdByUserId: user.id })
      .returning(),
    db
      .insert(funnels)
      .values({
        name: reservedId("funnel"),
        destination: "store",
        createdByUserId: user.id,
      })
      .returning(),
    db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        config,
        createdByUserId: user.id,
      })
      .returning(),
    db
      .insert(promptTemplates)
      .values({
        deliverableKind: "advertorial",
        name: reservedId("prompt"),
        status: "retired",
        retiredAt: new Date(),
        createdByUserId: user.id,
      })
      .returning(),
    db
      .insert(modelRoutes)
      .values({
        routeKey: modelRouteKeySchema.parse(
          `db_test_route_${randomUUID().replaceAll("-", "")}`,
        ),
        createdByUserId: user.id,
      })
      .returning(),
  ]);
  const product = firstRow(productRows);
  const audience = firstRow(audienceRows);
  const funnel = firstRow(funnelRows);
  const policy = firstRow(policyRows);
  const template = firstRow(templateRows);
  const route = firstRow(routeRows);
  const [promptVersionRows, routeVersionRows, workflowRows] = await Promise.all(
    [
      db
        .insert(promptVersions)
        .values({
          promptTemplateId: template.id,
          versionLabel: V1,
          content: "versioned test prompt",
          status: "active",
          createdByUserId: user.id,
        })
        .returning(),
      db
        .insert(modelRouteVersions)
        .values({
          modelRouteId: route.id,
          versionLabel: V1,
          model: "model-test",
          status: "active",
          createdByUserId: user.id,
        })
        .returning(),
      db
        .insert(generationWorkflows)
        .values({
          createdByUserId: user.id,
          deliverableKind: "advertorial",
          productId: product.id,
          audienceId: audience.id,
          funnelId: funnel.id,
          briefContext: context,
          launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
        })
        .returning(),
    ],
  );
  const promptVersion = firstRow(promptVersionRows);
  const routeVersion = firstRow(routeVersionRows);
  const workflow = firstRow(workflowRows);
  return {
    user,
    workflow,
    policy,
    promptVersionId: promptVersion.id,
    modelRouteVersionId: routeVersion.id,
    embeddingSpace: config.novelty.embeddingSpace,
  };
}

async function insertAttempt(
  fixture: Fixture,
  attemptNumber: number,
  direction: GenerationCandidateDirection,
  evaluation: GenerationEvaluation | null = null,
): Promise<GenerationAttempt> {
  return firstRow(
    await db
      .insert(generationAttempts)
      .values({
        generationWorkflowId: fixture.workflow.id,
        attemptNumber,
        candidateDirection: direction,
        evaluation,
      })
      .returning(),
  );
}

async function insertOutput(
  fixture: Fixture,
  attempt: GenerationAttempt,
  versionNumber: number,
  content: ReturnType<
    typeof generationOutputContentSchema.parse
  > = outputContent,
): Promise<GenerationOutput> {
  return firstRow(
    await db
      .insert(generationOutputs)
      .values({
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: attempt.id,
        versionNumber,
        deliverableKind: "advertorial",
        content,
        promptVersionId: fixture.promptVersionId,
        modelRouteVersionId: fixture.modelRouteVersionId,
        providerResponseId: reservedId("response"),
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning(),
  );
}

function service(
  implementations?: ExactCopyImplementationRegistry,
): NoveltyService {
  return createNoveltyService(db, {
    exactCopyKeys: {
      resolve: (keyVersion) => new TextEncoder().encode(`test:${keyVersion}`),
    },
    ...(implementations === undefined
      ? {}
      : { exactCopyImplementations: implementations }),
  });
}

async function evaluateCandidate(
  novelty: NoveltyService,
  fixture: Fixture,
  attempt: GenerationAttempt,
  embedding: readonly number[],
  judge?: NoveltyJudgeResult,
): ReturnType<NoveltyService["evaluateCandidateDirection"]> {
  return novelty.evaluateCandidateDirection({
    generationWorkflowId: fixture.workflow.id,
    generationAttemptId: attempt.id,
    generationPolicyId: fixture.policy.id,
    promptVersionId: fixture.promptVersionId,
    fingerprint: { embedding, space: fixture.embeddingSpace },
    ...(judge === undefined ? {} : { judge }),
    evaluatedAt: new Date("2026-08-31T18:00:00.000Z"),
  });
}

async function ensureCurrentCohort(user: User): Promise<ExactCopyCohortId> {
  const current = await db
    .select({ id: exactCopyCohorts.id })
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"))
    .limit(1);
  if (current[0] !== undefined) return current[0].id;
  const inserted = await db
    .insert(exactCopyCohorts)
    .values({
      canonicalizerVersion: V1,
      hashAlgorithmVersion: V1,
      keyVersion: configVersionLabelSchema.parse(
        `db_test.key.${randomUUID().slice(0, 8)}`,
      ),
      createdByUserId: user.id,
    })
    .onConflictDoNothing()
    .returning({ id: exactCopyCohorts.id });
  if (inserted[0] !== undefined) return inserted[0].id;
  const raced = await db
    .select({ id: exactCopyCohorts.id })
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"))
    .limit(1);
  if (raced[0] === undefined) throw new Error("expected a current cohort");
  return raced[0].id;
}

async function registryForCurrentCohorts(): Promise<ExactCopyImplementationRegistry> {
  const rows = await db
    .select({
      canonicalizerVersion: exactCopyCohorts.canonicalizerVersion,
      hashAlgorithmVersion: exactCopyCohorts.hashAlgorithmVersion,
    })
    .from(exactCopyCohorts)
    .where(eq(exactCopyCohorts.status, "current"));
  const defaultHasher = DEFAULT_EXACT_COPY_IMPLEMENTATIONS.hashers.get("v1");
  if (defaultHasher === undefined) throw new Error("missing test hasher");
  return {
    canonicalizers: new Map(
      rows.map((row) => [
        row.canonicalizerVersion,
        canonicalizeExactCopyMaterialV1,
      ]),
    ),
    hashers: new Map(
      rows.map((row) => [row.hashAlgorithmVersion, defaultHasher]),
    ),
  };
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("candidate novelty decisions", () => {
  it("persists one replay-safe fingerprint, reservation, and decision", async () => {
    const fixture = await insertFixture("candidate");
    const attempt = await insertAttempt(fixture, 1, {
      summary: "barrier repair",
      angle: "science first",
      hook: "why skin feels dry",
      keyElements: ["ceramides"],
    });
    const novelty = service();
    const first = await evaluateCandidate(novelty, fixture, attempt, [1, 0]);
    const replay = await evaluateCandidate(novelty, fixture, attempt, [1, 0]);
    await expect(
      evaluateCandidate(novelty, fixture, attempt, [0, 1]),
    ).rejects.toMatchObject({ code: "replay_conflict" });

    expect(first).toMatchObject({
      replayed: false,
      outcome: "novel",
    });
    expect(first.fingerprintId).not.toBeNull();
    expect(first.reservationId).not.toBeNull();
    expect(replay).toMatchObject({
      replayed: true,
      decisionId: first.decisionId,
      fingerprintId: first.fingerprintId,
      reservationId: first.reservationId,
    });
    expect(
      await db
        .select()
        .from(generationNoveltyDecisions)
        .where(eq(generationNoveltyDecisions.generationAttemptId, attempt.id)),
    ).toHaveLength(1);
  });

  it("fails closed before comparison when the provider space is incompatible", async () => {
    const fixture = await insertFixture("incompatible");
    const attempt = await insertAttempt(fixture, 1, {
      summary: "one direction",
      keyElements: [],
    });
    const result = await service().evaluateCandidateDirection({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: attempt.id,
      generationPolicyId: fixture.policy.id,
      promptVersionId: fixture.promptVersionId,
      fingerprint: {
        embedding: [1, 0],
        space: { ...fixture.embeddingSpace, model: "another-embedding-model" },
      },
      evaluatedAt: new Date("2026-08-31T18:00:00.000Z"),
    });

    expect(result.outcome).toBe("failed_unknown");
    expect(result.evidence.notes).toContain(
      "failure:embedding_space_incompatible",
    );
    expect(result.fingerprintId).toBeNull();
    expect(result.reservationId).toBeNull();
    expect(
      await service().evaluateCandidateDirection({
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: attempt.id,
        generationPolicyId: fixture.policy.id,
        promptVersionId: fixture.promptVersionId,
        fingerprint: {
          embedding: [1, 0],
          space: {
            ...fixture.embeddingSpace,
            model: "another-embedding-model",
          },
        },
        evaluatedAt: new Date("2026-08-31T18:00:00.000Z"),
      }),
    ).toMatchObject({ replayed: true, outcome: "failed_unknown" });
  });

  it("requires exact judge provenance on replay while preserving identical failures", async () => {
    const judgeRoute = modelRouteKeySchema.parse("novelty_judge");
    const fixture = await insertFixture("judge-replay", "cosine", judgeRoute);
    const attempt = await insertAttempt(fixture, 1, {
      summary: "judge replay direction",
      keyElements: [],
    });
    const judge: NoveltyJudgeResult = {
      modelRouteKey: judgeRoute,
      promptVersionId: fixture.promptVersionId,
      verdict: "different",
    };
    const novelty = service();

    const first = await evaluateCandidate(
      novelty,
      fixture,
      attempt,
      [1, 0],
      judge,
    );
    await expect(
      evaluateCandidate(novelty, fixture, attempt, [1, 0], {
        ...judge,
        modelRouteKey: modelRouteKeySchema.parse("another_judge"),
      }),
    ).rejects.toMatchObject({ code: "replay_conflict" });
    await expect(
      evaluateCandidate(novelty, fixture, attempt, [1, 0], {
        ...judge,
        promptVersionId: promptVersionIdSchema.parse(randomUUID()),
      }),
    ).rejects.toMatchObject({ code: "replay_conflict" });
    await expect(
      evaluateCandidate(novelty, fixture, attempt, [1, 0], {
        ...judge,
        verdict: "similar",
      }),
    ).rejects.toMatchObject({ code: "replay_conflict" });
    expect(
      await evaluateCandidate(novelty, fixture, attempt, [1, 0], judge),
    ).toMatchObject({ replayed: true, decisionId: first.decisionId });

    const failureAttempt = await insertAttempt(fixture, 2, {
      summary: "judge failure replay direction",
      keyElements: [],
    });
    const failedJudge: NoveltyJudgeResult = {
      ...judge,
      modelRouteKey: modelRouteKeySchema.parse("mismatched_judge"),
    };
    expect(
      await evaluateCandidate(
        novelty,
        fixture,
        failureAttempt,
        [0, 1],
        failedJudge,
      ),
    ).toMatchObject({ replayed: false, outcome: "failed_unknown" });
    expect(
      await evaluateCandidate(
        novelty,
        fixture,
        failureAttempt,
        [0, 1],
        failedJudge,
      ),
    ).toMatchObject({ replayed: true, outcome: "failed_unknown" });
  });

  it("serializes a semantic check and reservation so concurrent directions have one winner", async () => {
    const fixture = await insertFixture("race");
    const firstAttempt = await insertAttempt(fixture, 1, {
      summary: "science-led barrier repair",
      angle: "science",
      keyElements: [],
    });
    const secondAttempt = await insertAttempt(fixture, 2, {
      summary: "dermatologist explains the barrier",
      angle: "expert education",
      keyElements: [],
    });
    expect(createNoveltyConceptKey(firstAttempt.candidateDirection)).not.toBe(
      createNoveltyConceptKey(secondAttempt.candidateDirection),
    );

    const novelty = service();
    const results = await Promise.all([
      evaluateCandidate(novelty, fixture, firstAttempt, [1, 0]),
      evaluateCandidate(novelty, fixture, secondAttempt, [0.999, 0.001]),
    ]);
    expect(results.map((result) => result.outcome).sort()).toEqual([
      "no_acceptable_candidate",
      "novel",
    ]);
    expect(
      await db
        .select()
        .from(generationNoveltyReservations)
        .where(
          eq(
            generationNoveltyReservations.generationWorkflowId,
            fixture.workflow.id,
          ),
        ),
    ).toHaveLength(1);
  });

  it("reconciles the real decision-release-replay lifecycle before output", async () => {
    const fixture = await insertFixture("released-reservation-reclaim");
    await ensureCurrentCohort(fixture.user);
    const novelty = service(await registryForCurrentCohorts());
    const attempt = await insertAttempt(
      fixture,
      1,
      {
        summary: "concept released before an effect",
        keyElements: ["one"],
      },
      passingEvaluation,
    );
    const first = await evaluateCandidate(novelty, fixture, attempt, [1, 0]);
    expect(first).toMatchObject({ replayed: false, outcome: "novel" });
    expect(first.reservationId).not.toBeNull();
    if (first.reservationId === null) return;
    await db
      .update(generationNoveltyReservations)
      .set({
        status: "released",
        releasedAt: new Date("2026-08-31T17:59:00.000Z"),
      })
      .where(eq(generationNoveltyReservations.id, first.reservationId));

    const replay = await evaluateCandidate(novelty, fixture, attempt, [1, 0]);

    expect(replay).toMatchObject({
      replayed: true,
      outcome: "novel",
      reservationId: first.reservationId,
    });
    const reclaimed = firstRow(
      await db
        .select()
        .from(generationNoveltyReservations)
        .where(eq(generationNoveltyReservations.id, first.reservationId)),
    );
    expect(reclaimed).toMatchObject({
      status: "reserved",
      releasedAt: null,
      generationFingerprintId: first.fingerprintId,
    });

    const output = await insertOutput(
      fixture,
      attempt,
      1,
      generationOutputContentSchema.parse({
        deliverableKind: "advertorial",
        headline: reservedId("reclaimed-output"),
        sections: [{ body: reservedId("reclaimed-body") }],
      }),
    );
    const outputInput = {
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: attempt.id,
      generationOutputId: output.id,
      generationPolicyId: fixture.policy.id,
      fingerprint: { embedding: [0, 1], space: fixture.embeddingSpace },
      evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
    } as const;
    expect(await novelty.evaluateOutput(outputInput)).toMatchObject({
      replayed: false,
      outcome: "novel",
      reservationId: first.reservationId,
    });

    await db
      .update(generationNoveltyReservations)
      .set({
        status: "released",
        releasedAt: new Date("2026-08-31T18:06:00.000Z"),
      })
      .where(eq(generationNoveltyReservations.id, first.reservationId));
    await expect(novelty.evaluateOutput(outputInput)).rejects.toMatchObject({
      code: "replay_conflict",
    });
  });

  it("keeps another attempt from claiming a released reservation", async () => {
    const fixture = await insertFixture("released-reservation-conflict");
    const holder = await insertAttempt(fixture, 1, {
      summary: "one active-cycle concept",
      keyElements: ["one"],
    });
    const novelty = service();
    const first = await evaluateCandidate(novelty, fixture, holder, [1, 0]);
    expect(first).toMatchObject({ outcome: "novel" });
    expect(first.reservationId).not.toBeNull();
    if (first.reservationId === null) return;
    await db
      .update(generationNoveltyReservations)
      .set({
        status: "released",
        releasedAt: new Date("2026-08-31T17:59:00.000Z"),
      })
      .where(eq(generationNoveltyReservations.id, first.reservationId));
    const contender = await insertAttempt(
      fixture,
      2,
      holder.candidateDirection,
    );

    const result = await evaluateCandidate(novelty, fixture, contender, [0, 1]);

    expect(result).toMatchObject({
      outcome: "no_acceptable_candidate",
      reservationId: null,
      evidence: { notes: expect.arrayContaining(["reservation_conflict"]) },
    });
    expect(
      firstRow(
        await db
          .select()
          .from(generationNoveltyReservations)
          .where(eq(generationNoveltyReservations.id, first.reservationId)),
      ).status,
    ).toBe("released");
  });

  it.each([
    {
      distanceFunction: "cosine",
      first: [1, 0],
      second: [0.99, 0.01],
    },
    { distanceFunction: "l2", first: [0, 0], second: [0.1, 0] },
    {
      distanceFunction: "inner_product",
      first: [1, 0],
      second: [0.9, 0],
    },
  ] satisfies readonly {
    readonly distanceFunction: EmbeddingDistanceFunction;
    readonly first: readonly number[];
    readonly second: readonly number[];
  }[])(
    "executes exact $distanceFunction search inside its compatible space",
    async ({ distanceFunction, first, second }) => {
      const fixture = await insertFixture(
        `distance-${distanceFunction}`,
        distanceFunction,
      );
      const firstAttempt = await insertAttempt(fixture, 1, {
        summary: "first direction",
        keyElements: [],
      });
      const secondAttempt = await insertAttempt(fixture, 2, {
        summary: "second direction",
        keyElements: [],
      });
      const novelty = service();
      expect(
        (await evaluateCandidate(novelty, fixture, firstAttempt, first))
          .outcome,
      ).toBe("novel");
      const compared = await evaluateCandidate(
        novelty,
        fixture,
        secondAttempt,
        second,
      );
      expect(compared.outcome).toBe("no_acceptable_candidate");
      expect(compared.evidence.nearestMatches).toHaveLength(1);
    },
  );
});

describe("output novelty decisions", () => {
  it("fans out exact-copy hashes and blocks a match under any required cohort", async () => {
    const fixture = await insertFixture("exact-copy");
    await ensureCurrentCohort(fixture.user);
    const implementations = await registryForCurrentCohorts();
    const novelty = service(implementations);
    const firstAttempt = await insertAttempt(
      fixture,
      1,
      { summary: "first", keyElements: [] },
      passingEvaluation,
    );
    const secondAttempt = await insertAttempt(
      fixture,
      2,
      { summary: "second", keyElements: [] },
      passingEvaluation,
    );
    expect(
      (await evaluateCandidate(novelty, fixture, firstAttempt, [1, 0])).outcome,
    ).toBe("novel");
    expect(
      (await evaluateCandidate(novelty, fixture, secondAttempt, [0, 1]))
        .outcome,
    ).toBe("novel");
    const firstOutput = await insertOutput(fixture, firstAttempt, 1);
    const secondOutput = await insertOutput(fixture, secondAttempt, 2);

    const first = await novelty.evaluateOutput({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: firstAttempt.id,
      generationOutputId: firstOutput.id,
      generationPolicyId: fixture.policy.id,
      fingerprint: { embedding: [1, 0], space: fixture.embeddingSpace },
      evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
    });
    await expect(
      novelty.evaluateOutput({
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: firstAttempt.id,
        generationOutputId: generationOutputIdSchema.parse(randomUUID()),
        generationPolicyId: fixture.policy.id,
        fingerprint: { embedding: [1, 0], space: fixture.embeddingSpace },
        evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "output_not_found" });
    await expect(
      novelty.evaluateOutput({
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: firstAttempt.id,
        generationOutputId: firstOutput.id,
        generationPolicyId: fixture.policy.id,
        fingerprint: { embedding: [0, 1], space: fixture.embeddingSpace },
        evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
      }),
    ).rejects.toMatchObject({ code: "replay_conflict" });
    const second = await novelty.evaluateOutput({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: secondAttempt.id,
      generationOutputId: secondOutput.id,
      generationPolicyId: fixture.policy.id,
      fingerprint: { embedding: [0, 1], space: fixture.embeddingSpace },
      evaluatedAt: new Date("2026-08-31T18:06:00.000Z"),
    });

    expect(first.outcome).toBe("novel");
    expect(second.outcome).toBe("no_acceptable_candidate");
    expect(
      second.evidence.exactCopyComparisons.some(
        (comparison) => comparison.matched,
      ),
    ).toBe(true);
    expect(JSON.stringify(second.evidence)).not.toContain(
      "Actual narrative copy",
    );
    expect(
      await db
        .select()
        .from(generationExactCopyHashes)
        .where(
          eq(generationExactCopyHashes.generationOutputId, secondOutput.id),
        ),
    ).not.toHaveLength(0);
  });

  it("serializes equal exact-copy checks across concurrent workflows", async () => {
    const [firstFixture, secondFixture] = await Promise.all([
      insertFixture("exact-copy-race-a"),
      insertFixture("exact-copy-race-b"),
    ]);
    await ensureCurrentCohort(firstFixture.user);
    const implementations = await registryForCurrentCohorts();
    const novelty = service(implementations);
    const [firstAttempt, secondAttempt] = await Promise.all([
      insertAttempt(
        firstFixture,
        1,
        { summary: "race concept a", keyElements: [] },
        passingEvaluation,
      ),
      insertAttempt(
        secondFixture,
        1,
        { summary: "race concept b", keyElements: [] },
        passingEvaluation,
      ),
    ]);
    await Promise.all([
      evaluateCandidate(novelty, firstFixture, firstAttempt, [1, 0]),
      evaluateCandidate(novelty, secondFixture, secondAttempt, [0, 1]),
    ]);
    const concurrentContent = generationOutputContentSchema.parse({
      ...outputContent,
      headline: "Concurrent exact-copy identity",
    });
    const [firstOutput, secondOutput] = await Promise.all([
      insertOutput(firstFixture, firstAttempt, 1, concurrentContent),
      insertOutput(secondFixture, secondAttempt, 1, concurrentContent),
    ]);

    const results = await Promise.all([
      novelty.evaluateOutput({
        generationWorkflowId: firstFixture.workflow.id,
        generationAttemptId: firstAttempt.id,
        generationOutputId: firstOutput.id,
        generationPolicyId: firstFixture.policy.id,
        fingerprint: { embedding: [1, 0], space: firstFixture.embeddingSpace },
        evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
      }),
      novelty.evaluateOutput({
        generationWorkflowId: secondFixture.workflow.id,
        generationAttemptId: secondAttempt.id,
        generationOutputId: secondOutput.id,
        generationPolicyId: secondFixture.policy.id,
        fingerprint: {
          embedding: [0, 1],
          space: secondFixture.embeddingSpace,
        },
        evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
      }),
    ]);

    expect(results.map((result) => result.outcome).sort()).toEqual([
      "no_acceptable_candidate",
      "novel",
    ]);
  });

  it("persists failed_unknown and no partial hashes when one protected cohort is unavailable", async () => {
    const fixture = await insertFixture("unavailable-cohort");
    await ensureCurrentCohort(fixture.user);
    const currentImplementations = await registryForCurrentCohorts();
    const novelty = service(currentImplementations);
    const priorAttempt = await insertAttempt(
      fixture,
      1,
      { summary: "prior", keyElements: [] },
      passingEvaluation,
    );
    const candidateAttempt = await insertAttempt(
      fixture,
      2,
      { summary: "candidate", keyElements: [] },
      passingEvaluation,
    );
    await evaluateCandidate(novelty, fixture, priorAttempt, [1, 0]);
    await evaluateCandidate(novelty, fixture, candidateAttempt, [0, 1]);
    const priorOutput = await insertOutput(fixture, priorAttempt, 1);
    const candidateOutput = await insertOutput(fixture, candidateAttempt, 2);
    await novelty.evaluateOutput({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: priorAttempt.id,
      generationOutputId: priorOutput.id,
      generationPolicyId: fixture.policy.id,
      fingerprint: { embedding: [1, 0], space: fixture.embeddingSpace },
      evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
    });

    const unavailable = firstRow(
      await db
        .insert(exactCopyCohorts)
        .values({
          canonicalizerVersion:
            configVersionLabelSchema.parse("db_test_missing"),
          hashAlgorithmVersion: V1,
          keyVersion: configVersionLabelSchema.parse(
            `db_test.key.${randomUUID().slice(0, 8)}`,
          ),
          status: "superseded",
          createdByUserId: fixture.user.id,
        })
        .returning(),
    );
    await db.insert(generationExactCopyHashes).values({
      exactCopyCohortId: unavailable.id,
      generationOutputId: priorOutput.id,
      hashValue: exactCopyHashValueSchema.parse("ab".repeat(32)),
      generationPolicyId: fixture.policy.id,
      protectedUntil: new Date("2027-08-31T18:00:00.000Z"),
    });

    try {
      const result = await novelty.evaluateOutput({
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: candidateAttempt.id,
        generationOutputId: candidateOutput.id,
        generationPolicyId: fixture.policy.id,
        fingerprint: { embedding: [0, 1], space: fixture.embeddingSpace },
        evaluatedAt: new Date("2026-08-31T18:06:00.000Z"),
      });
      expect(result.outcome).toBe("failed_unknown");
      expect(result.evidence.notes).toContain(
        "failure:exact_copy_cohort_unavailable",
      );
      expect(
        await db
          .select()
          .from(generationExactCopyHashes)
          .where(
            eq(
              generationExactCopyHashes.generationOutputId,
              candidateOutput.id,
            ),
          ),
      ).toHaveLength(0);
    } finally {
      await db
        .delete(generationExactCopyHashes)
        .where(eq(generationExactCopyHashes.exactCopyCohortId, unavailable.id));
      await db
        .delete(exactCopyCohorts)
        .where(eq(exactCopyCohorts.id, unavailable.id));
    }
  });

  it("persists and replays failed_unknown when protected cohorts exceed evidence capacity", async () => {
    const fixture = await insertFixture("exact-copy-capacity");
    await ensureCurrentCohort(fixture.user);
    const novelty = service(await registryForCurrentCohorts());
    const priorAttempt = await insertAttempt(
      fixture,
      1,
      { summary: "protected prior output", keyElements: [] },
      passingEvaluation,
    );
    const candidateAttempt = await insertAttempt(
      fixture,
      2,
      { summary: "capacity candidate", keyElements: [] },
      passingEvaluation,
    );
    const priorOutput = await insertOutput(fixture, priorAttempt, 1);
    await evaluateCandidate(novelty, fixture, candidateAttempt, [0, 1]);
    const candidateOutput = await insertOutput(fixture, candidateAttempt, 2);
    const overflowCohorts = await db
      .insert(exactCopyCohorts)
      .values(
        Array.from({ length: 50 }, (_, index) => ({
          canonicalizerVersion: V1,
          hashAlgorithmVersion: V1,
          keyVersion: configVersionLabelSchema.parse(
            `db_test.capacity.${index}.${randomUUID().slice(0, 8)}`,
          ),
          status: "superseded" as const,
          createdByUserId: fixture.user.id,
        })),
      )
      .returning({ id: exactCopyCohorts.id });
    const overflowCohortIds = overflowCohorts.map((cohort) => cohort.id);

    try {
      await db.insert(generationExactCopyHashes).values(
        overflowCohorts.map((cohort) => ({
          exactCopyCohortId: cohort.id,
          generationOutputId: priorOutput.id,
          hashValue: exactCopyHashValueSchema.parse("cd".repeat(32)),
          generationPolicyId: fixture.policy.id,
          protectedUntil: new Date("2027-08-31T18:00:00.000Z"),
        })),
      );
      const input = {
        generationWorkflowId: fixture.workflow.id,
        generationAttemptId: candidateAttempt.id,
        generationOutputId: candidateOutput.id,
        generationPolicyId: fixture.policy.id,
        fingerprint: { embedding: [0, 1], space: fixture.embeddingSpace },
        evaluatedAt: new Date("2026-08-31T18:06:00.000Z"),
      } as const;

      const result = await novelty.evaluateOutput(input);
      expect(result).toMatchObject({
        replayed: false,
        outcome: "failed_unknown",
      });
      expect(result.evidence.exactCopyComparisons).toHaveLength(0);
      expect(result.evidence.notes).toEqual(
        expect.arrayContaining([
          "exact_copy_required_cohort_count:51",
          "exact_copy_evidence_capacity:50",
          "failure:exact_copy_evidence_capacity_exceeded",
        ]),
      );
      expect(
        await db
          .select()
          .from(generationExactCopyHashes)
          .where(
            eq(
              generationExactCopyHashes.generationOutputId,
              candidateOutput.id,
            ),
          ),
      ).toHaveLength(0);
      await expect(novelty.evaluateOutput(input)).resolves.toMatchObject({
        replayed: true,
        decisionId: result.decisionId,
        outcome: "failed_unknown",
      });
    } finally {
      await db
        .delete(generationExactCopyHashes)
        .where(
          inArray(
            generationExactCopyHashes.exactCopyCohortId,
            overflowCohortIds,
          ),
        );
      await db
        .delete(exactCopyCohorts)
        .where(inArray(exactCopyCohorts.id, overflowCohortIds));
    }
  });

  it("lets the configured quality floor reject an otherwise different output", async () => {
    const fixture = await insertFixture("quality");
    await ensureCurrentCohort(fixture.user);
    const implementations = await registryForCurrentCohorts();
    const failingEvaluation: GenerationEvaluation = {
      ...passingEvaluation,
      qualityScore: 0.5,
      qualityFloorPassed: false,
    };
    const attempt = await insertAttempt(
      fixture,
      1,
      { summary: "different but weak", keyElements: [] },
      failingEvaluation,
    );
    const novelty = service(implementations);
    await evaluateCandidate(novelty, fixture, attempt, [1, 0]);
    const output = await insertOutput(
      fixture,
      attempt,
      1,
      generationOutputContentSchema.parse({
        ...outputContent,
        headline: "A weak but otherwise different story",
      }),
    );
    const result = await novelty.evaluateOutput({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: attempt.id,
      generationOutputId: output.id,
      generationPolicyId: fixture.policy.id,
      fingerprint: { embedding: [1, 0], space: fixture.embeddingSpace },
      evaluatedAt: new Date("2026-08-31T18:05:00.000Z"),
    });
    expect(result.outcome).toBe("no_acceptable_candidate");
    expect(result.evidence.notes).toContain("quality_floor_not_met");
  });

  it("does not compare an expired fingerprint even when its space is compatible", async () => {
    const fixture = await insertFixture("expired");
    const firstAttempt = await insertAttempt(fixture, 1, {
      summary: "expired concept",
      keyElements: [],
    });
    const secondAttempt = await insertAttempt(fixture, 2, {
      summary: "new concept",
      keyElements: [],
    });
    await db.insert(generationFingerprints).values({
      generationWorkflowId: fixture.workflow.id,
      generationAttemptId: firstAttempt.id,
      subject: "candidate_direction",
      embedding: [1, 0],
      embeddingModel: fixture.embeddingSpace.model,
      embeddingDimensions: fixture.embeddingSpace.dimensions,
      distanceFunction: fixture.embeddingSpace.distanceFunction,
      fingerprintSchemaVersion: fixture.embeddingSpace.fingerprintSchemaVersion,
      generationPolicyId: fixture.policy.id,
      expiresAt: new Date("2026-08-30T18:00:00.000Z"),
    });
    const result = await evaluateCandidate(
      service(),
      fixture,
      secondAttempt,
      [1, 0],
    );
    expect(result.outcome).toBe("novel");
    expect(result.evidence.nearestMatches).toHaveLength(0);
  });
});
