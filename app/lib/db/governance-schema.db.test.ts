import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  exportContentTypeSchema,
  exportFormatKeySchema,
  exportIdSchema,
  exportPathnameSchema,
} from "~/schemas/export";
import {
  generatedOutputPathnameSchema,
  generationBriefContextSchema,
  generationOutputContentSchema,
  generationOutputFileIdSchema,
  type GenerationEvaluation,
  type GenerationUsage,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  modelRouteKeySchema,
} from "~/schemas/generation-config";
import { outboxEventIdSchema } from "~/schemas/outbox";

import { expectConstraintViolation } from "../../../tests/db/constraint-violations";
import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import { getDatabase } from "./client.server";
import type {
  Approval,
  GenerationAttempt,
  GenerationFingerprint,
  GenerationOutput,
  GenerationOutputFile,
  GenerationWorkflow,
  User,
} from "./db.types";
import {
  approvals,
  assets,
  audiences,
  exportPackages,
  funnels,
  generationAttempts,
  generationConceptCooldowns,
  generationFingerprints,
  generationOutputFiles,
  generationOutputs,
  generationPolicies,
  generationReuseAuthorizations,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "./schema";

/**
 * The Phase 4 governance foundation's constraints, proven against a real
 * Postgres: approvals that name their decider and stay one-per-version,
 * cooldowns that can never outlive the fingerprint enforcing them, reuse
 * authorizations bound to one run and spent once, exports born with a
 * pathname and an expiry, iteration intent that travels as a pair and keeps
 * its deliverable kind, and permanence that is granted only by a named
 * promoter. No product code writes these rows yet; this suite is the
 * contract the later Phase 4 MRs build on.
 *
 * Every identifier is reserved (`db_test…`) and every row chains to a
 * reserved person, so the sweep — which this suite's afterAll also exercises
 * end to end, including the new Phase 4 ordering — can always find it.
 */

const db = getDatabase();

const RESERVED_PREFIX = "db_test";
const DAY = 86_400_000;

function reservedId(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

const V1 = configVersionLabelSchema.parse("v1");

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
            exportRetentionDays: 14,
          },
          budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
          quantity: { maximumItemsPerRequest: 10 },
          creativeMemory: {
            cooldowns: { approvedConceptDays: 30, rejectedConceptDays: 90 },
            disclosure: { semanticDistanceThreshold: 0.35 },
            reuse: { approvedConcepts: true, rejectedConcepts: false },
          },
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

  return {
    user,
    productId: product.id,
    audienceId: audience.id,
    funnelId: funnel.id,
    policyId: policy.id,
    promptVersionId: promptVersion.id,
    modelRouteVersionId: routeVersion.id,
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
  attemptNumber = 1,
): Promise<GenerationAttempt> {
  return firstRow(
    await db
      .insert(generationAttempts)
      .values({
        generationWorkflowId: workflow.id,
        attemptNumber,
        status: "accepted",
        candidateDirection: { summary: "a direction", keyElements: [] },
        evaluation: passingEvaluation,
      })
      .returning(),
  );
}

type OutputOverrides = Partial<typeof generationOutputs.$inferInsert>;

async function insertOutput(
  fixture: GovernedFixture,
  workflow: GenerationWorkflow,
  attempt: GenerationAttempt,
  overrides: OutputOverrides = {},
): Promise<GenerationOutput> {
  return firstRow(
    await db
      .insert(generationOutputs)
      .values({
        generationWorkflowId: workflow.id,
        generationAttemptId: attempt.id,
        versionNumber: attempt.attemptNumber,
        deliverableKind: "advertorial",
        content: advertorialContent,
        promptVersionId: fixture.promptVersionId,
        modelRouteVersionId: fixture.modelRouteVersionId,
        providerResponseId: reservedId("resp"),
        usage,
        expiresAt: new Date(Date.now() + 30 * DAY),
        ...overrides,
      })
      .returning(),
  );
}

/** A workflow with one accepted attempt and its output — the unit every governance row judges. */
async function insertVersion(
  fixture: GovernedFixture,
  overrides: WorkflowOverrides = {},
): Promise<{
  workflow: GenerationWorkflow;
  attempt: GenerationAttempt;
  output: GenerationOutput;
}> {
  const workflow = await insertWorkflow(fixture, overrides);
  const attempt = await insertAttempt(workflow);
  const output = await insertOutput(fixture, workflow, attempt);
  return { workflow, attempt, output };
}

async function insertFingerprint(
  fixture: GovernedFixture,
  workflow: GenerationWorkflow,
  attempt: GenerationAttempt,
  expiresAt: Date,
): Promise<GenerationFingerprint> {
  return firstRow(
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
        expiresAt,
      })
      .returning(),
  );
}

async function insertOutputFile(
  workflow: GenerationWorkflow,
  output: GenerationOutput,
): Promise<GenerationOutputFile> {
  const fileId = generationOutputFileIdSchema.parse(randomUUID());
  return firstRow(
    await db
      .insert(generationOutputFiles)
      .values({
        id: fileId,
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
}

type ApprovalOverrides = Partial<typeof approvals.$inferInsert>;

async function insertApproval(
  fixture: GovernedFixture,
  workflow: GenerationWorkflow,
  output: GenerationOutput,
  overrides: ApprovalOverrides = {},
): Promise<Approval> {
  return firstRow(
    await db
      .insert(approvals)
      .values({
        generationOutputId: output.id,
        generationWorkflowId: workflow.id,
        requestedByUserId: fixture.user.id,
        ...overrides,
      })
      .returning(),
  );
}

function decided(
  fixture: GovernedFixture,
  status: "approved" | "rejected",
  feedback?: string,
): ApprovalOverrides {
  return {
    status,
    decidedAt: new Date(),
    decidedByUserId: fixture.user.id,
    ...(feedback === undefined ? {} : { feedback }),
  };
}

afterAll(async () => {
  // The sweep is also this suite's cleanup, which doubles as an end-to-end
  // proof that its Phase 4 ordering unwinds promoted assets, governance
  // rows, and iterating workflows before the outputs they point at.
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("approvals", () => {
  it("accepts an open request, then one decision, and reads them back", async () => {
    const fixture = await insertGovernedFixture("approval-happy");
    const { workflow, output } = await insertVersion(fixture);

    const requested = await insertApproval(fixture, workflow, output);
    expect(requested.status).toBe("requested");
    expect(requested.decidedByUserId).toBeNull();

    const [approved] = await db
      .update(approvals)
      .set({
        status: "approved",
        decidedAt: new Date(),
        decidedByUserId: fixture.user.id,
        feedback: "Ship it.",
      })
      .where(eq(approvals.id, requested.id))
      .returning();
    expect(approved?.status).toBe("approved");
    expect(approved?.feedback).toBe("Ship it.");
  });

  it("refuses a decision without a decider", async () => {
    const fixture = await insertGovernedFixture("approval-anonymous");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(approvals).values({
          generationOutputId: output.id,
          generationWorkflowId: workflow.id,
          requestedByUserId: fixture.user.id,
          status: "approved",
        }),
      "approvals_decided_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(approvals).values({
          generationOutputId: output.id,
          generationWorkflowId: workflow.id,
          requestedByUserId: fixture.user.id,
          status: "approved",
          decidedAt: new Date(),
        }),
      "approvals_decider_check",
    );
  });

  it("holds one open request per output version", async () => {
    const fixture = await insertGovernedFixture("approval-open-once");
    const { workflow, output } = await insertVersion(fixture);
    await insertApproval(fixture, workflow, output);

    await expectConstraintViolation(
      () => insertApproval(fixture, workflow, output),
      "uq_approvals_open",
    );
  });

  it("holds one decision per output version, ever", async () => {
    const fixture = await insertGovernedFixture("approval-decided-once");
    const { workflow, output } = await insertVersion(fixture);
    await insertApproval(
      fixture,
      workflow,
      output,
      decided(fixture, "rejected", "Too long."),
    );

    await expectConstraintViolation(
      () =>
        insertApproval(fixture, workflow, output, decided(fixture, "approved")),
      "uq_approvals_decided",
    );
  });

  it("requires a rejection to say why, and an open request to say nothing", async () => {
    const fixture = await insertGovernedFixture("approval-feedback");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        insertApproval(fixture, workflow, output, decided(fixture, "rejected")),
      "approvals_feedback_check",
    );
    await expectConstraintViolation(
      () => insertApproval(fixture, workflow, output, { feedback: "Not yet." }),
      "approvals_feedback_check",
    );
    await expectConstraintViolation(
      () =>
        insertApproval(
          fixture,
          workflow,
          output,
          decided(fixture, "approved", "   "),
        ),
      "approvals_feedback_blank_check",
    );
  });

  it("refuses an approval whose workflow is not its output's workflow", async () => {
    const fixture = await insertGovernedFixture("approval-cross");
    const { output } = await insertVersion(fixture);
    const otherWorkflow = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () => insertApproval(fixture, otherWorkflow, output),
      "fk_approvals_output_workflow",
    );
  });
});

describe("generation_outputs promotion", () => {
  it("accepts a promoted output: permanent, no expiry, a named promoter at a known time", async () => {
    const fixture = await insertGovernedFixture("promotion-happy");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow);

    const promoted = await insertOutput(fixture, workflow, attempt, {
      retentionClass: "permanent",
      expiresAt: null,
      promotedAt: new Date(),
      promotedByUserId: fixture.user.id,
    });

    expect(promoted.retentionClass).toBe("permanent");
    expect(promoted.expiresAt).toBeNull();
  });

  it("refuses a permanent output with an expiry", async () => {
    const fixture = await insertGovernedFixture("promotion-expiry");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow);

    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, attempt, {
          retentionClass: "permanent",
          promotedAt: new Date(),
          promotedByUserId: fixture.user.id,
        }),
      "generation_outputs_retention_expiry_check",
    );
  });

  it("refuses permanence without a promotion, and a promotion without a promoter", async () => {
    const fixture = await insertGovernedFixture("promotion-anonymous");
    const workflow = await insertWorkflow(fixture);
    const attempt = await insertAttempt(workflow);

    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, attempt, {
          retentionClass: "permanent",
          expiresAt: null,
        }),
      "generation_outputs_promoted_check",
    );
    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, attempt, {
          retentionClass: "permanent",
          expiresAt: null,
          promotedAt: new Date(),
        }),
      "generation_outputs_promoted_actor_check",
    );
    // And a temporary output cannot half-remember a promotion.
    await expectConstraintViolation(
      () =>
        insertOutput(fixture, workflow, attempt, {
          promotedAt: new Date(),
          promotedByUserId: fixture.user.id,
        }),
      "generation_outputs_promoted_check",
    );
  });
});

describe("generation_workflows iteration", () => {
  it("accepts an iteration that names its parent and feedback, and a child output with that parent", async () => {
    const fixture = await insertGovernedFixture("iteration-happy");
    const parent = await insertVersion(fixture);

    const child = await insertWorkflow(fixture, {
      parentOutputId: parent.output.id,
      iterationFeedback: "Lead with the texture.",
    });
    expect(child.parentOutputId).toBe(parent.output.id);

    const childAttempt = await insertAttempt(child);
    const childOutput = await insertOutput(fixture, child, childAttempt, {
      parentOutputId: parent.output.id,
    });
    expect(childOutput.parentOutputId).toBe(parent.output.id);

    // The parent row is untouched by the iteration (invariant 5).
    const parentAfter = firstRow(
      await db
        .select()
        .from(generationOutputs)
        .where(eq(generationOutputs.id, parent.output.id)),
    );
    expect(parentAfter).toEqual(parent.output);
  });

  it("requires the parent and the feedback together, and the feedback non-blank", async () => {
    const fixture = await insertGovernedFixture("iteration-pair");
    const parent = await insertVersion(fixture);

    await expectConstraintViolation(
      () => insertWorkflow(fixture, { parentOutputId: parent.output.id }),
      "generation_workflows_iteration_check",
    );
    await expectConstraintViolation(
      () => insertWorkflow(fixture, { iterationFeedback: "Shorter." }),
      "generation_workflows_iteration_check",
    );
    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          parentOutputId: parent.output.id,
          iterationFeedback: "   ",
        }),
      "generation_workflows_iteration_feedback_check",
    );
  });

  it("refuses a parent of another deliverable kind", async () => {
    const fixture = await insertGovernedFixture("iteration-kind");
    const parent = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        insertWorkflow(fixture, {
          deliverableKind: "creator_brief",
          briefContext: creatorBriefContext,
          creatorBriefDeadlineAt: new Date("2026-09-15T17:00:00.000Z"),
          parentOutputId: parent.output.id,
          iterationFeedback: "Make it a brief.",
        }),
      "fk_generation_workflows_parent_output_kind",
    );
  });

  it("holds a child output's parent to its workflow's declared parent", async () => {
    const fixture = await insertGovernedFixture("iteration-lineage");
    const parent = await insertVersion(fixture);
    const stranger = await insertVersion(fixture);
    const child = await insertWorkflow(fixture, {
      parentOutputId: parent.output.id,
      iterationFeedback: "Lead with the texture.",
    });
    const childAttempt = await insertAttempt(child);

    await expectConstraintViolation(
      () =>
        insertOutput(fixture, child, childAttempt, {
          parentOutputId: stranger.output.id,
        }),
      "fk_generation_outputs_workflow_parent",
    );

    // A workflow that declared no parent cannot produce a child.
    const plain = await insertWorkflow(fixture);
    const plainAttempt = await insertAttempt(plain);
    await expectConstraintViolation(
      () =>
        insertOutput(fixture, plain, plainAttempt, {
          parentOutputId: parent.output.id,
        }),
      "fk_generation_outputs_workflow_parent",
    );
  });
});

describe("generation_concept_cooldowns", () => {
  async function decidedVersion(
    label: string,
    outcome: "approved" | "rejected",
    fingerprintExpiresAt: Date,
  ): Promise<{
    fixture: GovernedFixture;
    workflow: GenerationWorkflow;
    attempt: GenerationAttempt;
    output: GenerationOutput;
    approval: Approval;
    fingerprint: GenerationFingerprint;
  }> {
    const fixture = await insertGovernedFixture(label);
    const { workflow, attempt, output } = await insertVersion(fixture);
    const approval = await insertApproval(
      fixture,
      workflow,
      output,
      decided(fixture, outcome, "A note."),
    );
    const fingerprint = await insertFingerprint(
      fixture,
      workflow,
      attempt,
      fingerprintExpiresAt,
    );
    return { fixture, workflow, attempt, output, approval, fingerprint };
  }

  it("accepts a cooldown that ends at or before its fingerprint's retention", async () => {
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-happy",
      "rejected",
      fingerprintExpiresAt,
    );

    const cooldown = firstRow(
      await db
        .insert(generationConceptCooldowns)
        .values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "rejected",
          generationFingerprintId: version.fingerprint.id,
          fingerprintExpiresAt: version.fingerprint.expiresAt,
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: fingerprintExpiresAt,
        })
        .returning(),
    );

    expect(cooldown.cooldownUntil.getTime()).toBe(
      version.fingerprint.expiresAt.getTime(),
    );
  });

  it("refuses a cooldown longer than the fingerprint that would enforce it", async () => {
    // Product brief §13, held by Postgres rather than promised by a sweep.
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-bound",
      "rejected",
      fingerprintExpiresAt,
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "rejected",
          generationFingerprintId: version.fingerprint.id,
          fingerprintExpiresAt: version.fingerprint.expiresAt,
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: new Date(fingerprintExpiresAt.getTime() + DAY),
        }),
      "generation_concept_cooldowns_fingerprint_bound_check",
    );
  });

  it("refuses a copied fingerprint expiry that is not the fingerprint's own", async () => {
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-lying-expiry",
      "approved",
      fingerprintExpiresAt,
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "approved",
          generationFingerprintId: version.fingerprint.id,
          fingerprintExpiresAt: new Date(fingerprintExpiresAt.getTime() + DAY),
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: new Date(fingerprintExpiresAt.getTime() + DAY),
        }),
      "fk_generation_concept_cooldowns_fingerprint",
    );
  });

  it("holds the outcome to the approval's actual decision", async () => {
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-outcome",
      "approved",
      fingerprintExpiresAt,
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "rejected",
          generationFingerprintId: version.fingerprint.id,
          fingerprintExpiresAt: version.fingerprint.expiresAt,
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: fingerprintExpiresAt,
        }),
      "fk_generation_concept_cooldowns_approval",
    );
  });

  it("refuses a cooldown on an open request", async () => {
    const fixture = await insertGovernedFixture("cooldown-open");
    const { workflow, attempt, output } = await insertVersion(fixture);
    const open = await insertApproval(fixture, workflow, output);
    const fingerprint = await insertFingerprint(
      fixture,
      workflow,
      attempt,
      new Date(Date.now() + 10 * DAY),
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: open.id,
          generationOutputId: output.id,
          generationAttemptId: attempt.id,
          outcome: "approved",
          generationFingerprintId: fingerprint.id,
          fingerprintExpiresAt: fingerprint.expiresAt,
          generationPolicyId: fixture.policyId,
          cooldownUntil: fingerprint.expiresAt,
        }),
      "fk_generation_concept_cooldowns_approval",
    );
  });

  it("refuses a fingerprint that measured another attempt", async () => {
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-stranger",
      "rejected",
      fingerprintExpiresAt,
    );
    const stranger = await insertVersion(version.fixture);
    const strangerFingerprint = await insertFingerprint(
      version.fixture,
      stranger.workflow,
      stranger.attempt,
      fingerprintExpiresAt,
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "rejected",
          generationFingerprintId: strangerFingerprint.id,
          fingerprintExpiresAt: strangerFingerprint.expiresAt,
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: fingerprintExpiresAt,
        }),
      "fk_generation_concept_cooldowns_fingerprint",
    );
  });

  it("pins the decision once a cooldown depends on it, and allows one cooldown per decision", async () => {
    const fingerprintExpiresAt = new Date(Date.now() + 10 * DAY);
    const version = await decidedVersion(
      "cooldown-pins",
      "approved",
      fingerprintExpiresAt,
    );
    const values = {
      approvalId: version.approval.id,
      generationOutputId: version.output.id,
      generationAttemptId: version.attempt.id,
      outcome: "approved" as const,
      generationFingerprintId: version.fingerprint.id,
      fingerprintExpiresAt: version.fingerprint.expiresAt,
      generationPolicyId: version.fixture.policyId,
      cooldownUntil: new Date(Date.now() + 5 * DAY),
    };
    await db.insert(generationConceptCooldowns).values(values);

    await expectConstraintViolation(
      () => db.insert(generationConceptCooldowns).values(values),
      "uq_generation_concept_cooldowns_approval",
    );
    // §17: a stored decision that a cooldown enforces cannot be rewritten.
    await expectConstraintViolation(
      () =>
        db
          .update(approvals)
          .set({ status: "rejected", feedback: "Changed my mind." })
          .where(eq(approvals.id, version.approval.id)),
      "fk_generation_concept_cooldowns_approval",
    );
  });

  it("refuses a window that has already ended", async () => {
    const version = await decidedVersion(
      "cooldown-window",
      "rejected",
      new Date(Date.now() + 10 * DAY),
    );

    await expectConstraintViolation(
      () =>
        db.insert(generationConceptCooldowns).values({
          approvalId: version.approval.id,
          generationOutputId: version.output.id,
          generationAttemptId: version.attempt.id,
          outcome: "rejected",
          generationFingerprintId: version.fingerprint.id,
          fingerprintExpiresAt: version.fingerprint.expiresAt,
          generationPolicyId: version.fixture.policyId,
          cooldownUntil: new Date(Date.now() - DAY),
        }),
      "generation_concept_cooldowns_window_check",
    );
  });
});

describe("generation_reuse_authorizations", () => {
  it("binds one prior concept to one target run and is spent by one of its attempts", async () => {
    const fixture = await insertGovernedFixture("reuse-happy");
    const prior = await insertVersion(fixture);
    const target = await insertWorkflow(fixture);
    const targetAttempt = await insertAttempt(target);

    const authorization = firstRow(
      await db
        .insert(generationReuseAuthorizations)
        .values({
          generationWorkflowId: target.id,
          priorOutputId: prior.output.id,
          authorizedByUserId: fixture.user.id,
          permitsExactCopy: false,
          reason: "The spring angle is wanted again.",
        })
        .returning(),
    );
    expect(authorization.consumedAt).toBeNull();

    await expectConstraintViolation(
      () =>
        db.insert(generationReuseAuthorizations).values({
          generationWorkflowId: target.id,
          priorOutputId: prior.output.id,
          authorizedByUserId: fixture.user.id,
          permitsExactCopy: true,
          reason: "Again.",
        }),
      "uq_generation_reuse_authorizations_target",
    );

    const [consumed] = await db
      .update(generationReuseAuthorizations)
      .set({ consumedAt: new Date(), consumedByAttemptId: targetAttempt.id })
      .where(eq(generationReuseAuthorizations.id, authorization.id))
      .returning();
    expect(consumed?.consumedByAttemptId).toBe(targetAttempt.id);
  });

  it("refuses consumption without an attempt, or by an attempt of another run", async () => {
    const fixture = await insertGovernedFixture("reuse-consume");
    const prior = await insertVersion(fixture);
    const target = await insertWorkflow(fixture);
    const stranger = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(generationReuseAuthorizations).values({
          generationWorkflowId: target.id,
          priorOutputId: prior.output.id,
          authorizedByUserId: fixture.user.id,
          permitsExactCopy: false,
          reason: "Wanted again.",
          consumedAt: new Date(),
        }),
      "generation_reuse_authorizations_consumed_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(generationReuseAuthorizations).values({
          generationWorkflowId: target.id,
          priorOutputId: prior.output.id,
          authorizedByUserId: fixture.user.id,
          permitsExactCopy: false,
          reason: "Wanted again.",
          consumedAt: new Date(),
          consumedByAttemptId: stranger.attempt.id,
        }),
      "fk_generation_reuse_authorizations_consumed_attempt",
    );
  });

  it("requires a reason", async () => {
    const fixture = await insertGovernedFixture("reuse-reason");
    const prior = await insertVersion(fixture);
    const target = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(generationReuseAuthorizations).values({
          generationWorkflowId: target.id,
          priorOutputId: prior.output.id,
          authorizedByUserId: fixture.user.id,
          permitsExactCopy: false,
          reason: "   ",
        }),
      "generation_reuse_authorizations_reason_check",
    );
  });
});

describe("exports", () => {
  function exportValues(
    fixture: GovernedFixture,
    workflow: GenerationWorkflow,
    output: GenerationOutput,
    overrides: Partial<typeof exportPackages.$inferInsert> = {},
  ): typeof exportPackages.$inferInsert {
    const id = exportIdSchema.parse(randomUUID());
    return {
      id,
      generationOutputId: output.id,
      generationWorkflowId: workflow.id,
      requestedByUserId: fixture.user.id,
      format: exportFormatKeySchema.parse("creative_package_zip"),
      formatVersion: V1,
      pathname: exportPathnameSchema.parse(`exports/${id}/package.zip`),
      contentType: exportContentTypeSchema.parse("application/zip"),
      expiresAt: new Date(Date.now() + 14 * DAY),
      ...overrides,
    };
  }

  it("accepts a pending intent and then a verified package", async () => {
    const fixture = await insertGovernedFixture("export-happy");
    const { workflow, output } = await insertVersion(fixture);

    const pending = firstRow(
      await db
        .insert(exportPackages)
        .values(exportValues(fixture, workflow, output))
        .returning(),
    );
    expect(pending.status).toBe("pending");

    const [ready] = await db
      .update(exportPackages)
      .set({
        status: "ready",
        readyAt: new Date(),
        checksumSha256: testChecksum(),
        sizeInBytes: 10_240,
      })
      .where(eq(exportPackages.id, pending.id))
      .returning();
    expect(ready?.status).toBe("ready");
  });

  it("refuses an export without a pathname", async () => {
    const fixture = await insertGovernedFixture("export-pathless");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.execute(
          sql`INSERT INTO exports (generation_output_id, generation_workflow_id, requested_by_user_id, format, format_version, content_type, expires_at) VALUES (${output.id}, ${workflow.id}, ${fixture.user.id}, 'creative_package_zip', 'v1', 'application/zip', now() + interval '1 day')`,
        ),
      'null value in column "pathname"',
    );
  });

  it("pins the pathname to the export's own prefix", async () => {
    const fixture = await insertGovernedFixture("export-prefix");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(exportPackages).values(
          exportValues(fixture, workflow, output, {
            pathname: exportPathnameSchema.parse(
              `exports/${randomUUID()}/package.zip`,
            ),
          }),
        ),
      "exports_pathname_check",
    );
  });

  it("requires a ready package to be verified, and nothing else to claim it is", async () => {
    const fixture = await insertGovernedFixture("export-ready");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(exportPackages).values(
          exportValues(fixture, workflow, output, {
            status: "ready",
            readyAt: new Date(),
            sizeInBytes: 10_240,
          }),
        ),
      "exports_ready_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(exportPackages).values(
          exportValues(fixture, workflow, output, {
            checksumSha256: testChecksum(),
          }),
        ),
      "exports_ready_facts_check",
    );
  });

  it("requires a failure to say why, and an expiry after creation", async () => {
    const fixture = await insertGovernedFixture("export-failure");
    const { workflow, output } = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db
          .insert(exportPackages)
          .values(
            exportValues(fixture, workflow, output, { status: "failed" }),
          ),
      "exports_failure_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(exportPackages).values(
          exportValues(fixture, workflow, output, {
            expiresAt: new Date(Date.now() - DAY),
          }),
        ),
      "exports_expiry_check",
    );
  });

  it("refuses an export whose workflow is not its output's workflow", async () => {
    const fixture = await insertGovernedFixture("export-cross");
    const { output } = await insertVersion(fixture);
    const otherWorkflow = await insertWorkflow(fixture);

    await expectConstraintViolation(
      () =>
        db
          .insert(exportPackages)
          .values(exportValues(fixture, otherWorkflow, output)),
      "fk_exports_output_workflow",
    );
  });
});

describe("assets with a generated origin", () => {
  it("accepts a Library asset that names the generated output and file it came from", async () => {
    const fixture = await insertGovernedFixture("origin-happy");
    const { workflow, output } = await insertVersion(fixture);
    const file = await insertOutputFile(workflow, output);

    const asset = firstRow(
      await db
        .insert(assets)
        .values({
          createdByUserId: fixture.user.id,
          purpose: "library_reference",
          originalFilename: "promoted.png",
          contentType: "image/png",
          generatedFromOutputId: output.id,
          generatedFromOutputFileId: file.id,
        })
        .returning(),
    );
    expect(asset.generatedFromOutputFileId).toBe(file.id);

    // One generated file becomes at most one Library asset.
    await expectConstraintViolation(
      () =>
        db.insert(assets).values({
          createdByUserId: fixture.user.id,
          purpose: "library_reference",
          originalFilename: "promoted-again.png",
          contentType: "image/png",
          generatedFromOutputId: output.id,
          generatedFromOutputFileId: file.id,
        }),
      "uq_assets_generated_from_output_file_id",
    );
  });

  it("refuses a file without its output, a file of another output, and a workflow input with an origin", async () => {
    const fixture = await insertGovernedFixture("origin-refusals");
    const { workflow, output } = await insertVersion(fixture);
    const file = await insertOutputFile(workflow, output);
    const stranger = await insertVersion(fixture);

    await expectConstraintViolation(
      () =>
        db.insert(assets).values({
          createdByUserId: fixture.user.id,
          purpose: "library_reference",
          originalFilename: "promoted.png",
          contentType: "image/png",
          generatedFromOutputFileId: file.id,
        }),
      "assets_generated_origin_check",
    );
    await expectConstraintViolation(
      () =>
        db.insert(assets).values({
          createdByUserId: fixture.user.id,
          purpose: "library_reference",
          originalFilename: "promoted.png",
          contentType: "image/png",
          generatedFromOutputId: stranger.output.id,
          generatedFromOutputFileId: file.id,
        }),
      "fk_assets_generated_from_output_file",
    );
    await expectConstraintViolation(
      () =>
        db.insert(assets).values({
          createdByUserId: fixture.user.id,
          purpose: "workflow_input",
          originalFilename: "promoted.png",
          contentType: "image/png",
          generatedFromOutputId: output.id,
        }),
      "assets_generated_origin_purpose_check",
    );
  });
});
