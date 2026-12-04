import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { sweepDbTestLeftovers } from "../../scripts/db-test-sweep";
import { ADVERTORIAL_PROMPT_POLICY } from "~/features/advertorial/advertorial-prompt-policy";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { getDatabase } from "~/lib/db/client.server";
import type { User } from "~/lib/db/db.types";
import {
  assets,
  audiences,
  funnels,
  generationAttempts,
  generationOutputs,
  generationWorkflows,
  modelRoutes,
  modelRouteVersions,
  products,
  promptTemplates,
  promptVersions,
  users,
} from "~/lib/db/schema";
import { sha256ChecksumSchema } from "~/schemas/asset";
import type { GenerationAttemptStatus } from "~/schemas/generation";
import {
  configVersionLabelSchema,
  modelRouteKeySchema,
} from "~/schemas/generation-config";
import { outboxEventIdSchema } from "~/schemas/outbox";
import type { WorkflowBusinessStatus } from "~/schemas/workflow";

import { loadHomePage } from "./home.loader.server";

const db = getDatabase();
const NOW = new Date("2026-09-02T12:00:00.000Z");

function reserved(label: string): string {
  return `db_test_home_${label}_${randomUUID()}`;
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
        displayName: "Home DB Test User",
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

async function insertWorkflow(
  fixture: Fixture,
  status: WorkflowBusinessStatus,
  createdAt: Date,
): Promise<typeof generationWorkflows.$inferSelect> {
  const terminal = ["completed", "failed", "cancelled"].includes(status);
  const unassigned = status === "queued";
  return first(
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
          angle: "A bounded dashboard fixture",
          supportingClaims: [],
          restrictions: [],
        },
        launchOutboxEventId: outboxEventIdSchema.parse(randomUUID()),
        status,
        executionBindingKind: unassigned ? "unassigned" : "owned",
        ...(unassigned ? {} : { sdkRunId: reserved("sdk_run") }),
        ...(status === "failed" ? { failureCode: "db_test_home_failure" } : {}),
        ...(terminal ? { terminalAt: NOW } : {}),
        createdAt,
      })
      .returning(),
  );
}

async function addTemporaryOutput(
  fixture: Fixture,
  workflow: typeof generationWorkflows.$inferSelect,
  expiresAt: Date,
  options: {
    readonly attemptNumber?: number;
    readonly attemptStatus?: GenerationAttemptStatus;
  } = {},
): Promise<void> {
  const attemptNumber = options.attemptNumber ?? 1;
  const attempt = first(
    await db
      .insert(generationAttempts)
      .values({
        generationWorkflowId: workflow.id,
        attemptNumber,
        status: options.attemptStatus ?? "accepted",
        candidateDirection: {
          summary: "A complete dashboard fixture",
          keyElements: [],
        },
        evaluation: {
          qualityScore: 1,
          qualityFloorPassed: true,
          brandSafetyPassed: true,
          brandSafetyFindings: [],
          claimsCompliancePassed: true,
          claimsFindings: [],
        },
      })
      .returning(),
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
  const promptVersion = first(
    await db
      .insert(promptVersions)
      .values({
        promptTemplateId: template.id,
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        content: ADVERTORIAL_PROMPT_POLICY.content,
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );
  const routeKey = modelRouteKeySchema.parse("text_default");
  const existingRoute = await db
    .select()
    .from(modelRoutes)
    .where(eq(modelRoutes.routeKey, routeKey))
    .limit(1);
  const route =
    existingRoute[0] ??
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
        versionLabel: configVersionLabelSchema.parse(
          `db_test.${randomUUID().slice(0, 8)}`,
        ),
        model: "dashboard-test-model",
        createdByUserId: fixture.user.id,
      })
      .returning(),
  );

  await db.insert(generationOutputs).values({
    generationWorkflowId: workflow.id,
    generationAttemptId: attempt.id,
    versionNumber: attemptNumber,
    deliverableKind: "advertorial",
    content: {
      deliverableKind: "advertorial",
      headline: "A complete generated advertorial",
      sections: [
        {
          heading: "The story",
          body: "Complete governed narrative copy grounded in the brief.",
        },
      ],
      callToAction: "Learn more",
    },
    promptVersionId: promptVersion.id,
    modelRouteVersionId: routeVersion.id,
    providerResponseId: reserved("response"),
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    retentionClass: "temporary",
    expiresAt,
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
  });
  await db
    .update(promptVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(promptVersions.id, promptVersion.id));
  await db
    .update(promptTemplates)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(promptTemplates.id, template.id));
  await db
    .update(modelRouteVersions)
    .set({ status: "retired", retiredAt: NOW })
    .where(eq(modelRouteVersions.id, routeVersion.id));
}

async function addReviewCandidate(fixture: Fixture): Promise<void> {
  await db.insert(assets).values({
    createdByUserId: fixture.user.id,
    purpose: "library_reference",
    originalFilename: "db-test-home-review.png",
    contentType: "image/png",
    sizeInBytes: 1024,
    processingStatus: "ready",
    checksumSha256: sha256ChecksumSchema.parse("a".repeat(64)),
    referenceStatus: "candidate",
  });
}

afterAll(async () => {
  const databaseUrl = process.env["DATABASE_URL"];
  if (databaseUrl === undefined) throw new Error("DATABASE_URL must be set");
  await sweepDbTestLeftovers(databaseUrl);
});

describe("Home dashboard against Postgres", () => {
  it("keeps owner work and role-specific review signals inside their authorization boundaries", async () => {
    const owner = await fixtureFor("owner");
    const stranger = await fixtureFor("stranger");
    const failed = await insertWorkflow(
      owner,
      "failed",
      new Date("2026-09-02T09:00:00.000Z"),
    );
    const completed = await insertWorkflow(
      owner,
      "completed",
      new Date("2026-09-02T10:00:00.000Z"),
    );
    const running = await insertWorkflow(
      owner,
      "running",
      new Date("2026-09-02T11:00:00.000Z"),
    );
    const strangerFailed = await insertWorkflow(
      stranger,
      "failed",
      new Date("2026-09-02T11:30:00.000Z"),
    );
    const expiry = new Date("2026-10-02T12:00:00.000Z");
    await addTemporaryOutput(owner, completed, expiry);
    await addTemporaryOutput(
      owner,
      completed,
      new Date("2026-09-02T11:00:00.000Z"),
      { attemptNumber: 2 },
    );
    await addTemporaryOutput(
      owner,
      completed,
      new Date("2026-10-03T12:00:00.000Z"),
      { attemptNumber: 3, attemptStatus: "rejected" },
    );
    await addTemporaryOutput(
      owner,
      running,
      new Date("2026-10-04T12:00:00.000Z"),
    );
    await addReviewCandidate(stranger);

    const creator = await loadHomePage(db, owner.auth, NOW);
    expect(creator.dashboard.activeWorkflowCount).toBe(1);
    expect(creator.dashboard.failedWorkflowCount).toBe(1);
    expect(creator.dashboard.temporaryOutputCount).toBe(1);
    expect(creator.dashboard.earliestTemporaryExpiry).toBe(
      expiry.toISOString(),
    );
    expect(creator.dashboard.awaitingLibraryReviewCount).toBeNull();
    expect(creator.dashboard.recentWorkflows.map((row) => row.id)).toContain(
      failed.id,
    );
    expect(
      creator.dashboard.recentWorkflows.map((row) => row.id),
    ).not.toContain(strangerFailed.id);
    expect(creator.dashboard.recentWorkflows).toHaveLength(3);

    const otherCreator = await loadHomePage(db, stranger.auth, NOW);
    expect(otherCreator.dashboard.recentWorkflows).toHaveLength(1);
    expect(otherCreator.dashboard.failedWorkflowCount).toBe(1);

    const reviewer = await loadHomePage(
      db,
      {
        ...owner.auth,
        scopes: ["reviewer"],
      },
      NOW,
    );
    expect(reviewer.dashboard.canViewWorkflows).toBe(false);
    expect(reviewer.dashboard.recentWorkflows).toEqual([]);
    expect(reviewer.dashboard.failedWorkflowCount).toBe(0);
    expect(reviewer.dashboard.awaitingLibraryReviewCount).toBe(1);

    const creatorReviewer = await loadHomePage(
      db,
      {
        ...owner.auth,
        scopes: ["creator", "reviewer"],
      },
      NOW,
    );
    expect(creatorReviewer.dashboard.recentWorkflows).toHaveLength(3);
    expect(creatorReviewer.dashboard.awaitingLibraryReviewCount).toBe(1);
  });
});
