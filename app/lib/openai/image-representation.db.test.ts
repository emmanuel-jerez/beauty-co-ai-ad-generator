import { randomUUID } from "node:crypto";

import { and, eq, inArray, like, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import { createAssetLibraryDao } from "~/lib/assets/asset-library.server";
import {
  assetDerivatives,
  assetImageRepresentationJobs,
  assetImageRepresentations,
  assets,
  auditEvents,
  outboxEvents,
  users,
} from "~/lib/db/schema";
import { createOutboxDao } from "~/lib/outbox/outbox.server";
import { dispatchOutboxBatch } from "~/lib/outbox/dispatcher.server";
import { derivativePathname } from "~/lib/storage/storage-paths";
import {
  imageRepresentationJobIdSchema,
  type ImageVisualProfile,
} from "~/schemas/image-representation";
import { outboxEventTypeSchema } from "~/schemas/outbox";
import { sha256ChecksumSchema } from "~/schemas/asset";

import { imageRepresentationConsumer } from "./image-representation-consumer.server";
import {
  CURRENT_IMAGE_REPRESENTATION,
  type ImageRepresentationExecutionContract,
} from "./image-representation-policy";
import { createImageRepresentationDao } from "./image-representation.server";

const RESERVED_PREFIX = "db_test";
const RUN_ID = randomUUID().replaceAll("-", "_");
const OWNER_CLERK_ID = `${RESERVED_PREFIX}_image_rep_owner_${RUN_ID}`;
const REVIEWER_CLERK_ID = `${RESERVED_PREFIX}_image_rep_reviewer_${RUN_ID}`;
const EVENT_TYPE = outboxEventTypeSchema.parse(
  `${RESERVED_PREFIX}.image_representation_${RUN_ID}`,
);
const ROLLOVER_EVENT_TYPE = outboxEventTypeSchema.parse(
  `${RESERVED_PREFIX}.image_representation_rollover_${RUN_ID}`,
);
const NEXT_IMAGE_REPRESENTATION = {
  kind: "visual_profile",
  representationVersion: "visual-profile-v2",
  schemaVersion: "visual-profile-schema-v2",
  promptVersion: "visual-profile-prompt-v2",
  modelRouteVersion: "image-enrichment-route-v2",
  imageDetail: "high",
  maxOutputTokens: 4_000,
} as const satisfies ImageRepresentationExecutionContract;
const CHECKSUM = sha256ChecksumSchema.parse("e".repeat(64));
const NOW = new Date("2026-08-25T18:00:00.000Z");
const PROFILE: ImageVisualProfile = {
  visibleText: [{ text: "Hydrate", confidence: "medium" }],
  subjects: [{ description: "Product bottle", confidence: "high" }],
  products: [],
  composition: {
    summary: "Centered pack shot",
    focalPoint: "Bottle",
    layout: "Portrait",
    confidence: "high",
  },
  colors: [],
  styles: [{ description: "Minimal", confidence: "medium" }],
  creativeSignals: {
    funnelStages: ["consideration"],
    themes: ["hydration"],
    callsToAction: [],
    confidence: "medium",
  },
  uncertaintyNotes: ["Product identity is not authoritative."],
};

const db = getDatabase();
const representations = createImageRepresentationDao(db, {
  eventTypeOverride: EVENT_TYPE,
});
let ownerUserId = "";
let reviewerUserId = "";
let assetId = "";

async function createUser(clerkUserId: string): Promise<string> {
  const rows = await db
    .insert(users)
    .values({ clerkUserId, email: `${clerkUserId}@example.test` })
    .returning({ id: users.id });
  const row = rows[0];
  if (row === undefined) throw new Error(`expected user ${clerkUserId}`);
  return row.id;
}

beforeAll(async () => {
  ownerUserId = await createUser(OWNER_CLERK_ID);
  reviewerUserId = await createUser(REVIEWER_CLERK_ID);
  const rows = await db
    .insert(assets)
    .values({
      createdByUserId: ownerUserId,
      purpose: "library_reference",
      originalFilename: "db-test-approved-reference.png",
      contentType: "image/png",
      sizeInBytes: 4096,
      processingStatus: "ready",
      checksumSha256: CHECKSUM,
      referenceStatus: "approved",
      retentionClass: "permanent",
      approvedAt: NOW,
      approvedByUserId: reviewerUserId,
    })
    .returning({ id: assets.id });
  const asset = rows[0];
  if (asset === undefined) throw new Error("expected an approved asset");
  assetId = asset.id;
  await db.insert(assetDerivatives).values({
    assetId,
    kind: "preview",
    pathname: derivativePathname(assetId, "preview", "image/webp"),
    contentType: "image/webp",
    pixelWidth: 1600,
    pixelHeight: 900,
    sizeInBytes: 120_000,
    checksumSha256: CHECKSUM,
  });
});

afterAll(async () => {
  await db
    .delete(auditEvents)
    .where(
      or(
        inArray(auditEvents.actorUserId, [ownerUserId, reviewerUserId]),
        and(
          eq(auditEvents.targetType, "asset"),
          eq(auditEvents.targetId, assetId),
        ),
      ),
    );
  await db
    .delete(outboxEvents)
    .where(inArray(outboxEvents.eventType, [EVENT_TYPE, ROLLOVER_EVENT_TYPE]));
  await db
    .delete(assetImageRepresentationJobs)
    .where(eq(assetImageRepresentationJobs.assetId, assetId));
  await db
    .delete(assetImageRepresentations)
    .where(eq(assetImageRepresentations.assetId, assetId));
  await db
    .delete(assetDerivatives)
    .where(eq(assetDerivatives.assetId, assetId));
  await db.delete(assets).where(eq(assets.id, assetId));
  await db
    .delete(users)
    .where(inArray(users.id, [ownerUserId, reviewerUserId]));
});

describe("versioned image-representation persistence", () => {
  it("refuses to repurpose the database-test event seam", () => {
    expect(() =>
      createImageRepresentationDao(db, {
        eventTypeOverride: outboxEventTypeSchema.parse(
          "product.image_representation_requested",
        ),
      }),
    ).toThrow(/reserved db_test namespace/u);
  });

  it("reconciles, retries, and completes one stable logical job identity", async () => {
    expect(await representations.reconcileCurrent({ limit: 10 })).toBe(1);
    expect(await representations.reconcileCurrent({ limit: 10 })).toBe(0);

    const jobs = await db
      .select()
      .from(assetImageRepresentationJobs)
      .where(eq(assetImageRepresentationJobs.assetId, assetId));
    const job = jobs[0];
    if (job === undefined) throw new Error("expected a reconciled job");
    expect(jobs).toHaveLength(1);
    expect(job).toMatchObject({
      sourceChecksumSha256: CHECKSUM,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
      status: "pending",
      retryGeneration: 0,
    });
    expect(
      await db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, EVENT_TYPE)),
    ).toHaveLength(1);

    const claimInput = {
      jobId: imageRepresentationJobIdSchema.parse(job.id),
      assetId,
      sourceChecksumSha256: CHECKSUM,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
      contract: CURRENT_IMAGE_REPRESENTATION,
      retryGeneration: 0,
      attemptedAt: NOW,
    };
    const claimed = await representations.claim(claimInput);
    expect(claimed).toMatchObject({
      status: "claimed",
      work: {
        pathname: derivativePathname(assetId, "preview", "image/webp"),
        contentType: "image/webp",
      },
    });
    if (claimed.status !== "claimed") throw new Error("expected claimed work");

    await representations.recordAttemptFailure({
      work: claimed.work,
      terminal: true,
      errorCode: "provider_refusal",
    });
    expect(
      await db
        .select({
          status: assetImageRepresentationJobs.status,
          lastErrorCode: assetImageRepresentationJobs.lastErrorCode,
        })
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.id, job.id)),
    ).toEqual([{ status: "failed", lastErrorCode: "provider_refusal" }]);
    expect(
      await db
        .select({ referenceStatus: assets.referenceStatus })
        .from(assets)
        .where(eq(assets.id, assetId)),
    ).toEqual([{ referenceStatus: "approved" }]);

    expect(
      await representations.retryFailed({
        assetId,
        actorUserId: reviewerUserId,
        requestedAt: new Date(NOW.getTime() + 1_000),
      }),
    ).toEqual({ status: "queued" });
    const retriedJobs = await db
      .select()
      .from(assetImageRepresentationJobs)
      .where(eq(assetImageRepresentationJobs.assetId, assetId));
    expect(retriedJobs).toHaveLength(1);
    expect(retriedJobs[0]).toMatchObject({
      id: job.id,
      status: "pending",
      retryGeneration: 1,
      lastErrorCode: null,
    });
    expect(
      await db
        .select()
        .from(outboxEvents)
        .where(eq(outboxEvents.eventType, EVENT_TYPE)),
    ).toHaveLength(2);

    const retryClaim = await representations.claim({
      ...claimInput,
      retryGeneration: 1,
      attemptedAt: new Date(NOW.getTime() + 2_000),
    });
    if (retryClaim.status !== "claimed") {
      throw new Error("expected retried work to be claimed");
    }
    expect(
      await representations.recordReady({
        work: retryClaim.work,
        contract: CURRENT_IMAGE_REPRESENTATION,
        responseId: "db_test_response_1",
        model: "gpt-evaluated",
        profile: PROFILE,
        searchableMarkdown: "# Derived visual profile\n\nUntrusted OCR.",
        usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
      }),
    ).toBe(true);
    expect(
      await representations.recordReady({
        work: retryClaim.work,
        contract: CURRENT_IMAGE_REPRESENTATION,
        responseId: "db_test_response_replay",
        model: "gpt-evaluated",
        profile: PROFILE,
        searchableMarkdown: "# Replay",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      }),
    ).toBe(false);

    const artifacts = await db
      .select()
      .from(assetImageRepresentations)
      .where(eq(assetImageRepresentations.assetId, assetId));
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      sourceChecksumSha256: CHECKSUM,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
      schemaVersion: CURRENT_IMAGE_REPRESENTATION.schemaVersion,
      promptVersion: CURRENT_IMAGE_REPRESENTATION.promptVersion,
      modelRouteVersion: CURRENT_IMAGE_REPRESENTATION.modelRouteVersion,
      providerResponseId: "db_test_response_1",
      usage: { inputTokens: 20, outputTokens: 10, totalTokens: 30 },
    });
    expect(
      await representations.retryFailed({
        assetId,
        actorUserId: reviewerUserId,
        requestedAt: new Date(NOW.getTime() + 3_000),
      }),
    ).toEqual({ status: "not-failed" });
  });

  it("refuses to mutate an artifact while allowing a new version beside it", async () => {
    const current = await db
      .select()
      .from(assetImageRepresentations)
      .where(eq(assetImageRepresentations.assetId, assetId));
    const artifact = current[0];
    if (artifact === undefined)
      throw new Error("expected the current artifact");

    try {
      await db
        .update(assetImageRepresentations)
        .set({ model: "rewritten-model" })
        .where(eq(assetImageRepresentations.id, artifact.id));
      throw new Error("expected immutable representation update to fail");
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error;
      expect(error.cause).toMatchObject({
        constraint: "asset_image_representations_immutable_check",
      });
    }

    await db.insert(assetImageRepresentations).values({
      assetId,
      kind: "visual_profile",
      sourceChecksumSha256: CHECKSUM,
      representationVersion: "visual-profile-v2",
      schemaVersion: "visual-profile-schema-v2",
      promptVersion: "visual-profile-prompt-v2",
      modelRouteVersion: "image-enrichment-route-v2",
      model: "gpt-next-evaluated",
      profile: PROFILE,
      searchableMarkdown: "# Version two",
      providerResponseId: "db_test_response_2",
      usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42 },
    });

    expect(
      await db
        .select({ version: assetImageRepresentations.representationVersion })
        .from(assetImageRepresentations)
        .where(eq(assetImageRepresentations.assetId, assetId)),
    ).toEqual(
      expect.arrayContaining([
        { version: CURRENT_IMAGE_REPRESENTATION.representationVersion },
        { version: "visual-profile-v2" },
      ]),
    );
  });

  it("does not execute queued old-version work under a newer contract and converges it explicitly", async () => {
    const rolloverChecksum = sha256ChecksumSchema.parse("d".repeat(64));
    const assetRows = await db
      .insert(assets)
      .values({
        createdByUserId: ownerUserId,
        purpose: "library_reference",
        originalFilename: "db-test-version-rollover-reference.png",
        contentType: "image/png",
        sizeInBytes: 4096,
        processingStatus: "ready",
        checksumSha256: rolloverChecksum,
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: new Date(NOW.getTime() + 5_000),
        approvedByUserId: reviewerUserId,
      })
      .returning({ id: assets.id });
    const rolloverAssetId = assetRows[0]?.id;
    if (rolloverAssetId === undefined) {
      throw new Error("expected an approved rollover fixture");
    }
    const rolloverRepresentations = createImageRepresentationDao(db, {
      eventTypeOverride: ROLLOVER_EVENT_TYPE,
    });

    try {
      await db.insert(assetDerivatives).values({
        assetId: rolloverAssetId,
        kind: "preview",
        pathname: derivativePathname(rolloverAssetId, "preview", "image/webp"),
        contentType: "image/webp",
        pixelWidth: 1600,
        pixelHeight: 900,
        sizeInBytes: 120_000,
        checksumSha256: rolloverChecksum,
      });
      expect(
        await rolloverRepresentations.reconcileCurrent({ limit: 10 }),
      ).toBe(1);
      const rolloverJobs = await db
        .select({ id: assetImageRepresentationJobs.id })
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, rolloverAssetId));
      const rolloverJob = rolloverJobs[0];
      if (rolloverJob === undefined) {
        throw new Error("expected a queued rollover job");
      }
      expect(
        await rolloverRepresentations.claim({
          jobId: imageRepresentationJobIdSchema.parse(rolloverJob.id),
          assetId: rolloverAssetId,
          sourceChecksumSha256: rolloverChecksum,
          representationVersion:
            CURRENT_IMAGE_REPRESENTATION.representationVersion,
          contract: NEXT_IMAGE_REPRESENTATION,
          retryGeneration: 0,
          attemptedAt: NOW,
        }),
      ).toEqual({ status: "unsupported-version" });

      const summary = await dispatchOutboxBatch(createOutboxDao(db), {
        eventTypes: [ROLLOVER_EVENT_TYPE],
        claimLimit: 1,
        concurrency: 1,
        consumerAttemptTimeoutMs: 5_000,
        inProcessConsumerRetries: 0,
        maxAttempts: 1,
        now: new Date(Date.now() + 60_000),
        consumer: imageRepresentationConsumer({
          dao: rolloverRepresentations,
          contract: NEXT_IMAGE_REPRESENTATION,
          blob: () => {
            throw new Error("an incompatible deployment must not read storage");
          },
          provider: () => {
            throw new Error(
              "an incompatible deployment must not contact the provider",
            );
          },
        }),
      });
      expect(summary).toEqual({
        claimed: 1,
        dispatched: 0,
        retried: 0,
        failed: 1,
      });
      expect(await rolloverRepresentations.reconcileFailedDeliveries()).toBe(1);

      const jobs = await db
        .select({
          status: assetImageRepresentationJobs.status,
          attemptCount: assetImageRepresentationJobs.attemptCount,
          lastAttemptAt: assetImageRepresentationJobs.lastAttemptAt,
          lastErrorCode: assetImageRepresentationJobs.lastErrorCode,
        })
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, rolloverAssetId));
      expect(jobs).toEqual([
        {
          status: "failed",
          attemptCount: 0,
          lastAttemptAt: null,
          lastErrorCode: "delivery_exhausted",
        },
      ]);
    } finally {
      await db
        .delete(auditEvents)
        .where(
          and(
            eq(auditEvents.targetType, "asset"),
            eq(auditEvents.targetId, rolloverAssetId),
          ),
        );
      await db
        .delete(outboxEvents)
        .where(eq(outboxEvents.eventType, ROLLOVER_EVENT_TYPE));
      await db
        .delete(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, rolloverAssetId));
      await db
        .delete(assetImageRepresentations)
        .where(eq(assetImageRepresentations.assetId, rolloverAssetId));
      await db
        .delete(assetDerivatives)
        .where(eq(assetDerivatives.assetId, rolloverAssetId));
      await db.delete(assets).where(eq(assets.id, rolloverAssetId));
    }
  });

  it("turns an exhausted abandoned delivery into retryable Library state", async () => {
    const exhaustedChecksum = sha256ChecksumSchema.parse("f".repeat(64));
    const assetRows = await db
      .insert(assets)
      .values({
        createdByUserId: ownerUserId,
        purpose: "library_reference",
        originalFilename: "db-test-exhausted-reference.png",
        contentType: "image/png",
        sizeInBytes: 4096,
        processingStatus: "ready",
        checksumSha256: exhaustedChecksum,
        referenceStatus: "approved",
        retentionClass: "permanent",
        approvedAt: new Date(NOW.getTime() + 10_000),
        approvedByUserId: reviewerUserId,
      })
      .returning({ id: assets.id });
    const exhaustedAssetId = assetRows[0]?.id;
    if (exhaustedAssetId === undefined) {
      throw new Error("expected an approved exhaustion fixture");
    }
    let exhaustedJobId = "";

    try {
      await db.insert(assetDerivatives).values({
        assetId: exhaustedAssetId,
        kind: "preview",
        pathname: derivativePathname(exhaustedAssetId, "preview", "image/webp"),
        contentType: "image/webp",
        pixelWidth: 1600,
        pixelHeight: 900,
        sizeInBytes: 120_000,
        checksumSha256: exhaustedChecksum,
      });
      expect(await representations.reconcileCurrent({ limit: 10 })).toBe(1);
      const jobRows = await db
        .select()
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, exhaustedAssetId));
      const job = jobRows[0];
      if (job === undefined) throw new Error("expected an exhaustion job");
      exhaustedJobId = job.id;
      const deliveryRows = await db
        .select()
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, EVENT_TYPE),
            like(outboxEvents.idempotencyKey, `%:${job.id}:0`),
          ),
        );
      const delivery = deliveryRows[0];
      if (delivery === undefined) {
        throw new Error("expected the initial delivery");
      }

      await db
        .update(outboxEvents)
        .set({ status: "dispatching", attempts: 1, claimedAt: NOW })
        .where(eq(outboxEvents.id, delivery.id));
      const claim = await representations.claim({
        jobId: imageRepresentationJobIdSchema.parse(job.id),
        assetId: exhaustedAssetId,
        sourceChecksumSha256: exhaustedChecksum,
        representationVersion:
          CURRENT_IMAGE_REPRESENTATION.representationVersion,
        contract: CURRENT_IMAGE_REPRESENTATION,
        retryGeneration: 0,
        attemptedAt: NOW,
      });
      expect(claim.status).toBe("claimed");

      const terminal = await createOutboxDao(db).releaseStalledClaims({
        eventTypes: [EVENT_TYPE],
        claimedBefore: new Date(NOW.getTime() + 1_000),
        maxAttempts: 1,
        now: NOW,
      });
      expect(terminal.failed).toBeGreaterThanOrEqual(1);
      expect(await representations.reconcileFailedDeliveries()).toBe(1);
      expect(await representations.reconcileFailedDeliveries()).toBe(0);

      const listed = await createAssetLibraryDao(db).listApprovedReferences({
        limit: 100,
      });
      expect(
        listed.find((candidate) => candidate.id === exhaustedAssetId)
          ?.aiReadiness,
      ).toBe("failed");
      expect(
        await representations.retryFailed({
          assetId: exhaustedAssetId,
          actorUserId: reviewerUserId,
          requestedAt: new Date(NOW.getTime() + 2_000),
        }),
      ).toEqual({ status: "queued" });
      expect(await representations.reconcileFailedDeliveries()).toBe(0);

      const afterRetry = await db
        .select()
        .from(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.id, job.id));
      expect(afterRetry[0]).toMatchObject({
        status: "pending",
        retryGeneration: 1,
        lastErrorCode: null,
      });
      const deliveryKeys = await db
        .select({ idempotencyKey: outboxEvents.idempotencyKey })
        .from(outboxEvents)
        .where(
          and(
            eq(outboxEvents.eventType, EVENT_TYPE),
            like(outboxEvents.idempotencyKey, `%:${job.id}:%`),
          ),
        );
      expect(deliveryKeys.map((row) => row.idempotencyKey).sort()).toEqual([
        `${EVENT_TYPE}:${job.id}:0`,
        `${EVENT_TYPE}:${job.id}:1`,
      ]);
    } finally {
      await db
        .delete(auditEvents)
        .where(
          and(
            eq(auditEvents.targetType, "asset"),
            eq(auditEvents.targetId, exhaustedAssetId),
          ),
        );
      if (exhaustedJobId !== "") {
        await db
          .delete(outboxEvents)
          .where(like(outboxEvents.idempotencyKey, `%:${exhaustedJobId}:%`));
      }
      await db
        .delete(assetImageRepresentationJobs)
        .where(eq(assetImageRepresentationJobs.assetId, exhaustedAssetId));
      await db
        .delete(assetImageRepresentations)
        .where(eq(assetImageRepresentations.assetId, exhaustedAssetId));
      await db
        .delete(assetDerivatives)
        .where(eq(assetDerivatives.assetId, exhaustedAssetId));
      await db.delete(assets).where(eq(assets.id, exhaustedAssetId));
    }
  });
});
