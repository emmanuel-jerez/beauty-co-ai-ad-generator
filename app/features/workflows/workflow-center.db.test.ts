import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { sweepDbTestLeftovers } from "../../../scripts/db-test-sweep";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  audiences,
  auditEvents,
  funnels,
  generationAttempts,
  generationOutputs,
  generationPolicies,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  outboxEvents,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "~/lib/db/schema";
import {
  applyGenerationLaunchEvent,
  requestGenerationCancellation,
} from "~/lib/generation/lifecycle.server";
import { commitGenerationRequest } from "~/lib/generation/request.server";
import {
  GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
  generationCancellationRequestedPayloadSchema,
  type GenerationBriefContext,
  type GenerationEvaluation,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import {
  configVersionLabelSchema,
  generationPolicyConfigSchema,
  modelRouteKeySchema,
} from "~/schemas/generation-config";

import { retryTextDeliverableGeneration } from "~/features/text-deliverables/retry.server";
import { TOF_AD_PROMPT_POLICY } from "~/features/tof/tof-prompt-policy";

import {
  loadOwnedWorkflowSummary,
  loadWorkflowCenter,
} from "./workflow-center.server";

/**
 * The Workflow Center's owner-scoped queries against Postgres: runs of all
 * four deliverables committed through the shared request boundary and moved
 * through the real lifecycle compare-and-swap, listed with their durable
 * progress and retry lineage, isolated per owner, and converging correctly
 * when cancellation meets a run that already finished.
 */
const db = getDatabase();
const RESERVED_PREFIX = "db_test";
const NOW = new Date("2026-09-02T09:00:00.000Z");
const PASSING_EVALUATION: GenerationEvaluation = {
  qualityScore: 0.9,
  qualityFloorPassed: true,
  brandSafetyPassed: true,
  brandSafetyFindings: [],
  claimsCompliancePassed: true,
  claimsFindings: [],
};

function reserved(label: string): string {
  return `${RESERVED_PREFIX}_${label}_${randomUUID()}`;
}

function versionLabel(): ReturnType<typeof configVersionLabelSchema.parse> {
  return configVersionLabelSchema.parse(`db_test.${randomUUID().slice(0, 8)}`);
}

function first<Row>(rows: Row[]): Row {
  const row = rows[0];
  if (row === undefined) throw new Error("expected one inserted row");
  return row;
}

interface Fixture {
  readonly user: User;
  readonly auth: AccessAuthContext;
  readonly productId: (typeof products.$inferSelect)["id"];
  readonly audienceId: (typeof audiences.$inferSelect)["id"];
  readonly funnelId: (typeof funnels.$inferSelect)["id"];
}

async function fixtureFor(label: string): Promise<Fixture> {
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

async function activePolicy(
  fixture: Fixture,
): Promise<typeof generationPolicies.$inferSelect> {
  return first(
    await db
      .insert(generationPolicies)
      .values({
        versionLabel: versionLabel(),
        config: generationPolicyConfigSchema.parse({
          attemptBudget: 2,
          novelty: {
            embeddingSpace: {
              model: "embedding-test",
              dimensions: 2,
              distanceFunction: "cosine",
              fingerprintSchemaVersion: configVersionLabelSchema.parse("v1"),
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
          budgets: {
            perUserConcurrentWorkflows: 10,
            perUserDailyWorkflows: 20,
          },
          quantity: { maximumItemsPerRequest: 10 },
        }),
        status: "active",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
}

async function retirePolicy(
  policy: typeof generationPolicies.$inferSelect,
): Promise<void> {
  await db
    .update(generationPolicies)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(generationPolicies.id, policy.id));
}

const advertorialBrief: GenerationBriefContext = {
  deliverableKind: "advertorial",
  angle: "The barrier story",
  supportingClaims: [],
  restrictions: [],
};
const creatorBriefBrief: GenerationBriefContext = {
  deliverableKind: "creator_brief",
  angle: "A morning ritual",
  platform: "Instagram",
  targetDurationSeconds: 30,
  deliverableFormat: "Vertical video",
  deadlineAt: "2026-09-20T09:00:00.000Z",
  talkingPoints: ["Core product benefit"],
  requiredShots: [],
  requiredClaims: [],
  prohibitedClaims: [],
  callToAction: "Learn more",
};
function adBrief(kind: "tof_ad" | "bof_ad"): GenerationBriefContext {
  return {
    deliverableKind: kind,
    outputMode: "copy_only",
    quantity: 1,
    placements: [{ name: "Meta feed", aspectRatio: "4:5" }],
    callToAction: "Shop now",
    requiredBadges: [],
    requiredClaims: [],
    prohibitedClaims: [],
  };
}

async function commit(
  fixture: Fixture,
  briefContext: GenerationBriefContext,
  now: Date,
): Promise<GenerationWorkflowId> {
  const committed = await commitGenerationRequest(
    db,
    fixture.auth,
    {
      productId: fixture.productId,
      audienceId: fixture.audienceId,
      funnelId: fixture.funnelId,
      briefContext,
      sources: [
        {
          kind: "pasted_text",
          text: "Reference notes the run may read as untrusted evidence.",
          purpose: "supporting_material",
        },
      ],
    },
    now,
  );
  return committed.workflowId;
}

async function claim(
  workflowId: GenerationWorkflowId,
  sdkRunId: string,
): Promise<void> {
  await applyGenerationLaunchEvent(db, {
    workflowId,
    event: { type: "claim-execution", sdkRunId },
    now: NOW,
  });
}

/** The governed FK targets an output row needs; their content is irrelevant here. */
async function outputProvenance(fixture: Fixture): Promise<{
  readonly promptVersionId: (typeof promptVersions.$inferSelect)["id"];
  readonly modelRouteVersionId: (typeof modelRouteVersions.$inferSelect)["id"];
}> {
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
        versionLabel: versionLabel(),
        content: TOF_AD_PROMPT_POLICY.content,
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const routeKey = modelRouteKeySchema.parse("text_default");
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
  const routeVersion = first(
    await db
      .insert(modelRouteVersions)
      .values({
        modelRouteId: route.id,
        versionLabel: versionLabel(),
        model: "text-test",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  return {
    promptVersionId: promptVersion.id,
    modelRouteVersionId: routeVersion.id,
  };
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("Workflow Center against Postgres", () => {
  it("lists one owner's runs across all four deliverables with progress, lineage, and isolation", async () => {
    const owner = await fixtureFor("workflow_center_owner");
    const stranger = await fixtureFor("workflow_center_stranger");
    const policy = await activePolicy(owner);
    try {
      // Oldest first, spaced apart, so the newest-first order is unambiguous.
      const minute = 60_000;
      const failedAdvertorial = await commit(
        owner,
        advertorialBrief,
        new Date(NOW.getTime() - 50 * minute),
      );
      await claim(failedAdvertorial, "wrun_db_test_center_failed");
      await applyGenerationLaunchEvent(db, {
        workflowId: failedAdvertorial,
        event: {
          type: "fail-execution",
          sdkRunId: "wrun_db_test_center_failed",
        },
        failureCode: "no_acceptable_candidate",
        now: NOW,
      });
      await db.insert(generationAttempts).values({
        generationWorkflowId: failedAdvertorial,
        attemptNumber: 1,
        status: "failed",
        candidateDirection: { summary: "A repeated concept", keyElements: [] },
        errorCode: "no_acceptable_candidate",
      });

      const completedTof = await commit(
        owner,
        adBrief("tof_ad"),
        new Date(NOW.getTime() - 40 * minute),
      );
      await claim(completedTof, "wrun_db_test_center_completed");
      const attempt = first(
        await db
          .insert(generationAttempts)
          .values({
            generationWorkflowId: completedTof,
            attemptNumber: 1,
            status: "accepted",
            candidateDirection: {
              summary: "A distinct awareness angle",
              keyElements: ["barrier"],
            },
            evaluation: PASSING_EVALUATION,
          })
          .returning(),
      );
      const provenance = await outputProvenance(owner);
      const expiresAt = new Date("2026-10-02T09:00:00.000Z");
      const insertTemporaryOutput = async (
        generationAttemptId: typeof attempt.id,
        versionNumber: number,
        outputExpiresAt: Date,
      ): Promise<void> => {
        await db.insert(generationOutputs).values({
          generationWorkflowId: completedTof,
          generationAttemptId,
          versionNumber,
          deliverableKind: "tof_ad",
          content: {
            deliverableKind: "tof_ad",
            items: [
              {
                placementName: "Meta feed",
                copy: {
                  headline: "Barrier first",
                  primaryText: "Complete governed ad copy.",
                  callToAction: "Shop now",
                },
              },
            ],
          },
          promptVersionId: provenance.promptVersionId,
          modelRouteVersionId: provenance.modelRouteVersionId,
          providerResponseId: reserved("resp"),
          usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
          retentionClass: "temporary",
          expiresAt: outputExpiresAt,
        });
      };
      await insertTemporaryOutput(attempt.id, 1, expiresAt);
      const rejectedAttempt = first(
        await db
          .insert(generationAttempts)
          .values({
            generationWorkflowId: completedTof,
            attemptNumber: 2,
            status: "rejected",
            candidateDirection: {
              summary: "A rejected awareness angle",
              keyElements: ["barrier"],
            },
            evaluation: PASSING_EVALUATION,
          })
          .returning(),
      );
      await insertTemporaryOutput(
        rejectedAttempt.id,
        2,
        new Date("2026-09-30T09:00:00.000Z"),
      );
      const expiredAttempt = first(
        await db
          .insert(generationAttempts)
          .values({
            generationWorkflowId: completedTof,
            attemptNumber: 3,
            status: "accepted",
            candidateDirection: {
              summary: "An expired accepted angle",
              keyElements: ["barrier"],
            },
            evaluation: PASSING_EVALUATION,
          })
          .returning(),
      );
      await insertTemporaryOutput(
        expiredAttempt.id,
        3,
        new Date("2026-09-02T08:00:00.000Z"),
      );
      await applyGenerationLaunchEvent(db, {
        workflowId: completedTof,
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_db_test_center_completed",
        },
        now: NOW,
      });

      const cancelledBrief = await commit(
        owner,
        creatorBriefBrief,
        new Date(NOW.getTime() - 30 * minute),
      );
      await claim(cancelledBrief, "wrun_db_test_center_cancelled");
      await requestGenerationCancellation(db, {
        workflowId: cancelledBrief,
        cancellationActorUserId: owner.user.id,
        now: NOW,
      });
      await applyGenerationLaunchEvent(db, {
        workflowId: cancelledBrief,
        event: { type: "confirm-cancellation" },
        now: NOW,
      });

      const queuedBof = await commit(
        owner,
        adBrief("bof_ad"),
        new Date(NOW.getTime() - 20 * minute),
      );
      const strangersRun = await commit(
        stranger,
        adBrief("bof_ad"),
        new Date(NOW.getTime() - 10 * minute),
      );

      // The retry lineage the Workflow Center reads is the append-only audit
      // fact the owning feature records with a fresh committed run.
      const retried = await retryTextDeliverableGeneration(
        db,
        owner.auth,
        "advertorial",
        failedAdvertorial,
        NOW,
      );

      const center = await loadWorkflowCenter(db, owner.auth, "all", NOW);
      expect(center.rows.map((row) => row.id)).toEqual([
        retried.workflowId,
        queuedBof,
        cancelledBrief,
        completedTof,
        failedAdvertorial,
      ]);
      expect(center.counts).toEqual({
        all: 5,
        active: 2,
        queued: 2,
        running: 0,
        completed: 1,
        failed: 1,
        cancelled: 1,
        retrying: 1,
      });
      const byId = new Map(center.rows.map((row) => [row.id, row]));
      expect(byId.get(failedAdvertorial)).toMatchObject({
        deliverableKind: "advertorial",
        status: "failed",
        failureCode: "no_acceptable_candidate",
        attemptCount: 1,
        acceptedAttemptCount: 0,
        latestAttemptStatus: "failed",
        versionCount: 0,
        sourceCount: 1,
        temporaryUntil: null,
        retriedFromWorkflowId: null,
        retriedByWorkflowIds: [retried.workflowId],
        retrying: true,
        retry: { eligible: true },
      });
      expect(byId.get(failedAdvertorial)?.terminalAt).not.toBeNull();
      expect(byId.get(retried.workflowId)).toMatchObject({
        deliverableKind: "advertorial",
        status: "queued",
        retriedFromWorkflowId: failedAdvertorial,
        retriedByWorkflowIds: [],
        retrying: false,
        retry: { eligible: false, reason: "not_terminal" },
      });
      expect(byId.get(completedTof)).toMatchObject({
        deliverableKind: "tof_ad",
        status: "completed",
        attemptCount: 3,
        acceptedAttemptCount: 2,
        latestAttemptStatus: "accepted",
        versionCount: 3,
        temporaryUntil: expiresAt,
        retry: { eligible: false, reason: "not_terminal" },
      });
      expect(byId.get(cancelledBrief)).toMatchObject({
        deliverableKind: "creator_brief",
        status: "cancelled",
        failureCode: null,
        retry: { eligible: true },
      });
      expect(byId.get(queuedBof)).toMatchObject({
        deliverableKind: "bof_ad",
        status: "queued",
      });
      expect(byId.has(strangersRun)).toBe(false);

      // Filters are the same durable read, narrowed.
      expect(
        (await loadWorkflowCenter(db, owner.auth, "retrying", NOW)).rows.map(
          (row) => row.id,
        ),
      ).toEqual([failedAdvertorial]);
      expect(
        (await loadWorkflowCenter(db, owner.auth, "active", NOW)).rows.map(
          (row) => row.id,
        ),
      ).toEqual([retried.workflowId, queuedBof]);

      // Access isolation: another creator sees only their own runs, and cannot
      // even learn that the owner's run exists.
      const strangersCenter = await loadWorkflowCenter(
        db,
        stranger.auth,
        "all",
        NOW,
      );
      expect(strangersCenter.rows.map((row) => row.id)).toEqual([strangersRun]);
      await expect(
        loadOwnedWorkflowSummary(db, stranger.auth, failedAdvertorial),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        loadOwnedWorkflowSummary(db, owner.auth, completedTof),
      ).resolves.toEqual({
        id: completedTof,
        deliverableKind: "tof_ad",
        status: "completed",
      });
      await expect(
        loadWorkflowCenter(
          db,
          { ...owner.auth, scopes: ["reviewer"] },
          "all",
          NOW,
        ),
      ).rejects.toMatchObject({ status: 403 });

      // Cancellation converges through the shared lifecycle: a queued run
      // records the request and its durable reconciliation event, while a
      // completed run stays completed and enqueues nothing.
      await requestGenerationCancellation(db, {
        workflowId: queuedBof,
        cancellationActorUserId: owner.user.id,
        now: NOW,
      });
      await requestGenerationCancellation(db, {
        workflowId: completedTof,
        cancellationActorUserId: owner.user.id,
        now: NOW,
      });
      const afterCancellation = await loadWorkflowCenter(
        db,
        owner.auth,
        "all",
        NOW,
      );
      expect(
        afterCancellation.rows.find((row) => row.id === queuedBof)?.status,
      ).toBe("cancel-requested");
      expect(
        afterCancellation.rows.find((row) => row.id === completedTof)?.status,
      ).toBe("completed");
      expect(afterCancellation.counts.active).toBe(2);
      const cancellationEvents = await db
        .select({ payload: outboxEvents.payload })
        .from(outboxEvents)
        .where(
          eq(
            outboxEvents.eventType,
            GENERATION_CANCELLATION_REQUESTED_EVENT_TYPE,
          ),
        );
      const cancelledIds = cancellationEvents.flatMap((event) => {
        const payload = generationCancellationRequestedPayloadSchema.safeParse(
          event.payload,
        );
        return payload.success ? [payload.data.workflowId] : [];
      });
      expect(cancelledIds).toContain(queuedBof);
      expect(cancelledIds).toContain(cancelledBrief);
      expect(cancelledIds).not.toContain(completedTof);
      // The audit trail agrees: the queued run's cancellation request is
      // history, the completed run's never happened.
      const cancellationAudit = (workflowId: GenerationWorkflowId) =>
        db
          .select({ id: auditEvents.id })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.action, "generation.workflow.cancel_requested"),
              eq(auditEvents.targetId, workflowId),
            ),
          );
      expect(await cancellationAudit(queuedBof)).toHaveLength(1);
      expect(await cancellationAudit(completedTof)).toEqual([]);
      const completedRow = first(
        await db
          .select({ status: generationWorkflows.status })
          .from(generationWorkflows)
          .where(eq(generationWorkflows.id, completedTof)),
      );
      expect(completedRow.status).toBe("completed");
    } finally {
      await retirePolicy(policy);
    }
  });
});
