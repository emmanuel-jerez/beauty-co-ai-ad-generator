import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase, type DatabaseTransaction } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  auditEvents,
  audiences,
  claimRules,
  exactCopyCohorts,
  funnels,
  generationAttempts,
  generationExactCopyHashes,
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
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  modelRouteKeySchema,
  promptTemplateIdSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";
import {
  exactCopyCohortIdSchema,
  exactCopyHashValueSchema,
} from "~/schemas/novelty";
import { outboxEventIdSchema } from "~/schemas/outbox";
import { expectConstraintViolation } from "../../../tests/db/constraint-violations";

import {
  applyGenerationConfigurationCommand,
  loadGenerationConfiguration,
} from "./configuration.server";
import { DEFAULT_EXACT_COPY_IMPLEMENTATIONS } from "~/lib/novelty/exact-copy.server";
import { evaluateExactCopy } from "~/lib/novelty/exact-copy-store.server";

const db = getDatabase();
const NOW = new Date("2026-09-01T20:00:00.000Z");
const V1 = configVersionLabelSchema.parse("v1");
const TEST_KEY_BYTES = Uint8Array.from(Buffer.alloc(32, 7));
const TEST_KEY_BASE64 = Buffer.from(TEST_KEY_BYTES).toString("base64");
const BRIEF_CONTEXT = generationBriefContextSchema.parse({
  deliverableKind: "advertorial",
  angle: "A governed database-test angle",
  supportingClaims: [],
  restrictions: [],
});
const OUTPUT_CONTENT = generationOutputContentSchema.parse({
  deliverableKind: "advertorial",
  headline: "Governed rotation coverage",
  sections: [{ body: "Database-test output content." }],
});
const POLICY_CONFIG: GenerationPolicyConfig = {
  attemptBudget: 3,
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
  budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
  quantity: { maximumItemsPerRequest: 10 },
};

function reserved(label: string): string {
  return `db_test_${label}_${randomUUID()}`;
}

function first<Row>(rows: Row[]): Row {
  const row = rows[0];
  if (row === undefined) throw new Error("expected one inserted row");
  return row;
}

interface ConfigurationFixture {
  readonly user: User;
  readonly auth: AccessAuthContext;
  readonly productId: (typeof products.$inferSelect)["id"];
  readonly audienceId: (typeof audiences.$inferSelect)["id"];
  readonly funnelId: (typeof funnels.$inferSelect)["id"];
}

async function configurationFixture(
  label: string,
): Promise<ConfigurationFixture> {
  const clerkUserId = reserved(label);
  const user = first(
    await db
      .insert(users)
      .values({
        clerkUserId,
        email: `${clerkUserId}@example.test`,
        displayName: "DB Test Administrator",
      })
      .returning(),
  );
  const product = first(
    await db
      .insert(products)
      .values({ name: reserved("product"), createdByUserId: user.id })
      .returning(),
  );
  const [audienceRows, funnelRows] = await Promise.all([
    db
      .insert(audiences)
      .values({
        name: reserved("audience"),
        createdByUserId: user.id,
      })
      .returning(),
    db
      .insert(funnels)
      .values({
        name: reserved("funnel"),
        destination: "Storefront",
        createdByUserId: user.id,
      })
      .returning(),
  ]);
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
    audienceId: first(audienceRows).id,
    funnelId: first(funnelRows).id,
  };
}

interface ProtectedCohortFixture {
  readonly cohortId: (typeof exactCopyCohorts.$inferSelect)["id"];
  readonly outputId: (typeof generationOutputs.$inferSelect)["id"];
  readonly protectedKeyVersion: string;
  readonly proposedKeyVersion: string;
}

async function protectedCohortFixture(
  fixture: ConfigurationFixture,
): Promise<ProtectedCohortFixture> {
  const protectedKeyVersion = configVersionLabelSchema.parse(
    `db_test.key.${randomUUID().slice(0, 8)}`,
  );
  const proposedKeyVersion = configVersionLabelSchema.parse(
    `db_test.key.${randomUUID().slice(0, 8)}`,
  );
  const [policyRows, templateRows, routeRows] = await Promise.all([
    db
      .insert(generationPolicies)
      .values({
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        config: POLICY_CONFIG,
        status: "retired",
        retiredAt: NOW,
        createdByUserId: fixture.user.id,
      })
      .returning(),
    db
      .insert(promptTemplates)
      .values({
        deliverableKind: "advertorial",
        name: reserved("rotation_prompt"),
        status: "retired",
        retiredAt: NOW,
        createdByUserId: fixture.user.id,
      })
      .returning(),
    db
      .insert(modelRoutes)
      .values({
        routeKey: modelRouteKeySchema.parse(
          `db_test_route_${randomUUID().replaceAll("-", "")}`,
        ),
        createdByUserId: fixture.user.id,
      })
      .returning(),
  ]);
  const policy = first(policyRows);
  const template = first(templateRows);
  const route = first(routeRows);
  const [promptRows, routeVersionRows, workflowRows] = await Promise.all([
    db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: V1,
        content: "Versioned database-test prompt.",
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
    db
      .insert(modelRouteVersions)
      .values({
        modelRouteId: route.id,
        versionLabel: V1,
        model: "database-test-model",
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
    db
      .insert(generationWorkflows)
      .values({
        createdByUserId: fixture.user.id,
        deliverableKind: "advertorial",
        productId: fixture.productId,
        audienceId: fixture.audienceId,
        funnelId: fixture.funnelId,
        briefContext: BRIEF_CONTEXT,
        launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
      })
      .returning(),
  ]);
  const prompt = first(promptRows);
  const routeVersion = first(routeVersionRows);
  const workflow = first(workflowRows);
  const attempt = first(
    await db
      .insert(generationAttempts)
      .values({
        generationWorkflowId: workflow.id,
        attemptNumber: 1,
        candidateDirection: {
          summary: "Governed rotation",
          keyElements: [],
        },
      })
      .returning(),
  );
  const output = first(
    await db
      .insert(generationOutputs)
      .values({
        generationWorkflowId: workflow.id,
        generationAttemptId: attempt.id,
        versionNumber: 1,
        deliverableKind: "advertorial",
        content: OUTPUT_CONTENT,
        promptVersionId: prompt.id,
        modelRouteVersionId: routeVersion.id,
        providerResponseId: reserved("rotation_response"),
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        expiresAt: new Date("2026-10-01T20:00:00.000Z"),
      })
      .returning(),
  );
  const cohort = first(
    await db
      .insert(exactCopyCohorts)
      .values({
        canonicalizerVersion: V1,
        hashAlgorithmVersion: V1,
        keyVersion: protectedKeyVersion,
        status: "superseded",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  await db.insert(generationExactCopyHashes).values({
    exactCopyCohortId: cohort.id,
    generationOutputId: output.id,
    hashValue: exactCopyHashValueSchema.parse("c".repeat(64)),
    generationPolicyId: policy.id,
    protectedUntil: new Date("2099-01-01T00:00:00.000Z"),
  });
  return {
    cohortId: cohort.id,
    outputId: output.id,
    protectedKeyVersion,
    proposedKeyVersion,
  };
}

async function databaseBackendPid(tx: DatabaseTransaction): Promise<number> {
  const result = await tx.execute<{ pid: number }>(
    sql`SELECT pg_backend_pid()::integer AS pid`,
  );
  const pid = result.rows[0]?.pid;
  if (pid === undefined) throw new Error("expected a database backend pid");
  return pid;
}

async function waitForBlockedCohortRotation(pid: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await db.execute<{ granted: boolean }>(sql`
      SELECT granted
      FROM pg_locks
      WHERE pid = ${pid}
        AND relation = 'exact_copy_cohorts'::regclass
        AND mode = 'ExclusiveLock'
    `);
    if (result.rows.some((row) => !row.granted)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    "expected cohort rotation to wait for the evaluator's SHARE lock",
  );
}

class RollbackRotation extends Error {}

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

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("governed generation configuration against Postgres", () => {
  it("authorizes administrators and atomically activates immutable prompt versions", async () => {
    const fixture = await configurationFixture("configuration");
    const creatorOnly: AccessAuthContext = {
      ...fixture.auth,
      scopes: ["creator"],
    };

    expect(
      await responseStatus(loadGenerationConfiguration(db, creatorOnly)),
    ).toBe(403);
    expect(
      await responseStatus(
        applyGenerationConfigurationCommand(db, creatorOnly, {
          kind: "create_product",
          name: reserved("unauthorized_product"),
          description: null,
        }),
      ),
    ).toBe(403);

    const createdTemplate = await applyGenerationConfigurationCommand(
      db,
      fixture.auth,
      {
        kind: "create_prompt_template",
        deliverableKind: "creator_brief",
        name: reserved("creator_prompt"),
      },
    );
    await expectConstraintViolation(
      () =>
        db.insert(promptTemplates).values({
          deliverableKind: "creator_brief",
          name: reserved("database_guarded_creator_prompt"),
          createdByUserId: fixture.user.id,
        }),
      "uq_prompt_templates_active_deliverable",
    );
    expect(
      await responseStatus(
        applyGenerationConfigurationCommand(db, fixture.auth, {
          kind: "create_prompt_template",
          deliverableKind: "creator_brief",
          name: reserved("ambiguous_creator_prompt"),
        }),
      ),
    ).toBe(409);

    const firstVersion = await applyGenerationConfigurationCommand(
      db,
      fixture.auth,
      {
        kind: "create_prompt_version",
        promptTemplateId: createdTemplate.id,
        versionLabel: "v1",
        content: "First immutable prompt.",
      },
    );
    const secondVersion = await applyGenerationConfigurationCommand(
      db,
      fixture.auth,
      {
        kind: "create_prompt_version",
        promptTemplateId: createdTemplate.id,
        versionLabel: "v2",
        content: "Second immutable prompt.",
      },
    );
    await applyGenerationConfigurationCommand(db, fixture.auth, {
      kind: "activate_prompt_version",
      id: firstVersion.id,
    });
    await applyGenerationConfigurationCommand(db, fixture.auth, {
      kind: "activate_prompt_version",
      id: secondVersion.id,
    });

    const versions = await db
      .select()
      .from(promptVersions)
      .where(
        eq(
          promptVersions.promptTemplateId,
          promptTemplateIdSchema.parse(createdTemplate.id),
        ),
      );
    expect(
      versions.map((row) => [row.versionLabel, row.status]).sort(),
    ).toEqual([
      ["v1", "retired"],
      ["v2", "active"],
    ]);

    const snapshot = await loadGenerationConfiguration(db, fixture.auth);
    expect(snapshot.promptTemplates.map((row) => row.id)).toContain(
      createdTemplate.id,
    );
    const configurationAudit = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(
        inArray(auditEvents.targetId, [
          createdTemplate.id,
          firstVersion.id,
          secondVersion.id,
        ]),
      );
    expect(configurationAudit.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        "generation_config.prompt_template.created",
        "generation_config.prompt_version.created",
        "generation_config.prompt_version.activated",
      ]),
    );
  });

  it("serializes the aggregate rule-authority budget across concurrent admin commands", async () => {
    const fixture = await configurationFixture("rule_budget");
    const ruleText = "x".repeat(5_000);
    const createdIds: string[] = [];
    try {
      for (let index = 0; index < 5; index += 1) {
        const created = await applyGenerationConfigurationCommand(
          db,
          fixture.auth,
          {
            kind: "create_claim_rule",
            productId: fixture.productId,
            ruleKind: "required",
            claimText: `${String(index)}${ruleText.slice(1)}`,
          },
        );
        createdIds.push(created.id);
      }

      const competing = await Promise.allSettled(
        ["a", "b"].map((suffix) =>
          applyGenerationConfigurationCommand(db, fixture.auth, {
            kind: "create_claim_rule",
            productId: fixture.productId,
            ruleKind: "prohibited",
            claimText: `${suffix}${ruleText.slice(1)}`,
          }),
        ),
      );
      const fulfilled = competing.filter(
        (result) => result.status === "fulfilled",
      );
      const rejected = competing.filter(
        (result) => result.status === "rejected",
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const created = fulfilled[0];
      if (created?.status !== "fulfilled") {
        throw new Error("expected one accepted concurrent rule");
      }
      createdIds.push(created.value.id);
      const refused = rejected[0];
      if (refused?.status !== "rejected") {
        throw new Error("expected one refused concurrent rule");
      }
      expect(refused.reason).toBeInstanceOf(Response);
      if (!(refused.reason instanceof Response)) throw refused.reason;
      expect(refused.reason.status).toBe(409);

      const [activeRows, auditRows] = await Promise.all([
        db
          .select({ id: claimRules.id })
          .from(claimRules)
          .where(
            and(
              eq(claimRules.productId, fixture.productId),
              eq(claimRules.status, "active"),
            ),
          ),
        db
          .select({ targetId: auditEvents.targetId })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.action, "generation_config.claim_rule.created"),
              inArray(auditEvents.targetId, createdIds),
            ),
          ),
      ]);
      expect(activeRows.map((row) => row.id).sort()).toEqual(
        [...createdIds].sort(),
      );
      expect(auditRows).toHaveLength(6);
    } finally {
      await db
        .update(claimRules)
        .set({ status: "retired", retiredAt: NOW })
        .where(
          and(
            eq(claimRules.productId, fixture.productId),
            eq(claimRules.status, "active"),
          ),
        );
    }
  });

  it("rejects unavailable protected cohorts and serializes rotation behind evaluation", async () => {
    const originalRegistry = process.env["GENERATION_EXACT_COPY_KEYS"];
    let releaseEvaluation: (() => void) | undefined;
    try {
      const fixture = await configurationFixture("cohort_rotation");
      const protectedFixture = await protectedCohortFixture(fixture);
      const rotationCommand = {
        kind: "create_exact_copy_cohort" as const,
        canonicalizerVersion: V1,
        hashAlgorithmVersion: V1,
        keyVersion: protectedFixture.proposedKeyVersion,
      };

      process.env["GENERATION_EXACT_COPY_KEYS"] = JSON.stringify({
        [protectedFixture.proposedKeyVersion]: TEST_KEY_BASE64,
      });
      expect(
        await responseStatus(
          applyGenerationConfigurationCommand(
            db,
            fixture.auth,
            rotationCommand,
          ),
        ),
      ).toBe(409);

      process.env["GENERATION_EXACT_COPY_KEYS"] = JSON.stringify({
        [protectedFixture.protectedKeyVersion]: TEST_KEY_BASE64,
        [protectedFixture.proposedKeyVersion]: TEST_KEY_BASE64,
      });
      const currentBefore = await db
        .select({ id: exactCopyCohorts.id })
        .from(exactCopyCohorts)
        .where(eq(exactCopyCohorts.status, "current"));

      let announceEvaluationLock: (() => void) | undefined;
      const evaluationLocked = new Promise<void>((resolve) => {
        announceEvaluationLock = resolve;
      });
      const evaluationReleased = new Promise<void>((resolve) => {
        releaseEvaluation = resolve;
      });
      const evaluation = db.transaction(async (tx) => {
        const result = await evaluateExactCopy(tx, {
          outputId: protectedFixture.outputId,
          content: OUTPUT_CONTENT,
          evaluatedAt: NOW,
          keys: {
            resolve: (version) =>
              version === protectedFixture.protectedKeyVersion ||
              version === protectedFixture.proposedKeyVersion
                ? TEST_KEY_BYTES
                : undefined,
          },
          implementations: DEFAULT_EXACT_COPY_IMPLEMENTATIONS,
        });
        announceEvaluationLock?.();
        await evaluationReleased;
        return result;
      });
      await evaluationLocked;

      let announceWriter: ((pid: number) => void) | undefined;
      const writerStarted = new Promise<number>((resolve) => {
        announceWriter = resolve;
      });
      let rotatedId: (typeof exactCopyCohorts.$inferSelect)["id"] | undefined;
      const writer = db.transaction(async (tx) => {
        announceWriter?.(await databaseBackendPid(tx));
        // Neon nested transactions are savepoints. Keeping this public
        // command inside an outer transaction lets the test roll back the
        // global current-cohort change after proving the real writer path.
        const result = await applyGenerationConfigurationCommand(
          tx,
          fixture.auth,
          rotationCommand,
        );
        rotatedId = exactCopyCohortIdSchema.parse(result.id);
        expect(result.action).toBe(
          "generation_config.exact_copy_cohort.rotated",
        );
        expect(
          await tx
            .select({ id: exactCopyCohorts.id })
            .from(exactCopyCohorts)
            .where(eq(exactCopyCohorts.status, "current")),
        ).toEqual([{ id: result.id }]);
        throw new RollbackRotation();
      });
      const writerOutcome = writer.then(
        () => ({ status: "fulfilled" as const }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );

      let lockObservationError: unknown;
      try {
        await waitForBlockedCohortRotation(await writerStarted);
      } catch (error: unknown) {
        lockObservationError = error;
      } finally {
        releaseEvaluation?.();
      }
      const [evaluationResult, rotationOutcome] = await Promise.all([
        evaluation,
        writerOutcome,
      ]);
      if (lockObservationError !== undefined) throw lockObservationError;
      expect(evaluationResult).toMatchObject({
        comparisons: expect.any(Array),
        hashes: expect.any(Array),
        failures: expect.any(Array),
      });
      expect(rotationOutcome.status).toBe("rejected");
      if (rotationOutcome.status !== "rejected") {
        throw new Error("expected the outer rotation transaction to roll back");
      }
      expect(rotationOutcome.error).toBeInstanceOf(RollbackRotation);
      expect(rotatedId).toBeDefined();
      expect(
        await db
          .select({ id: exactCopyCohorts.id })
          .from(exactCopyCohorts)
          .where(eq(exactCopyCohorts.status, "current")),
      ).toEqual(currentBefore);
      expect(
        await db
          .select({ id: exactCopyCohorts.id })
          .from(exactCopyCohorts)
          .where(eq(exactCopyCohorts.id, protectedFixture.cohortId)),
      ).toHaveLength(1);
      if (rotatedId !== undefined) {
        expect(
          await db
            .select({ id: exactCopyCohorts.id })
            .from(exactCopyCohorts)
            .where(eq(exactCopyCohorts.id, rotatedId)),
        ).toHaveLength(0);
      }
    } finally {
      releaseEvaluation?.();
      if (originalRegistry === undefined) {
        delete process.env["GENERATION_EXACT_COPY_KEYS"];
      } else {
        process.env["GENERATION_EXACT_COPY_KEYS"] = originalRegistry;
      }
    }
  }, 60_000);
});
