import { randomUUID } from "node:crypto";

import { and, eq, inArray, or } from "drizzle-orm";
import * as Redacted from "effect/Redacted";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import type { AssetRetrievalProjection } from "~/lib/db/db.types";
import {
  assetImageRepresentations,
  assetRetrievalProjectionOperations,
  assetRetrievalProjections,
  assets,
  auditEvents,
  users,
} from "~/lib/db/schema";
import { sha256ChecksumSchema } from "~/schemas/asset";
import {
  imageRepresentationIdSchema,
  type ImageRepresentationId,
  type ImageVisualProfile,
} from "~/schemas/image-representation";
import {
  retrievalEnvironmentSchema,
  vectorStoreIdSchema,
  type RetrievalProjectionId,
  type VectorStoreId,
} from "~/schemas/retrieval-projection";

import { CURRENT_IMAGE_REPRESENTATION } from "./image-representation-policy";
import type { OpenAIRetrievalConfig } from "./openai-env.server";
import type {
  OpenAIRetrievalGateway,
  ProviderVectorStoreFile,
} from "./openai-retrieval.types";
import { createRetrievalCandidateDao } from "./retrieval-candidate.server";
import {
  OpenAIRetrievalError,
  RetrievalProjectionError,
} from "./retrieval-projection-errors.server";
import {
  RETRIEVAL_ATTRIBUTE_KEYS,
  RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
} from "./retrieval-projection-policy";
import {
  createRetrievalProjectionSynchronizer,
  runRetrievalProjectionReconciliation,
} from "./retrieval-projection-reconciler.server";
import { createRetrievalProjectionDao } from "./retrieval-projection.server";

const RESERVED_PREFIX = "db_test";
const RUN_ID = randomUUID().replaceAll("-", "_");
const CLERK_USER_ID = `${RESERVED_PREFIX}_retrieval_owner_${RUN_ID}`;
const ENVIRONMENT = retrievalEnvironmentSchema.parse(`test_${RUN_ID}`);
const RECOVERY_STORE = vectorStoreIdSchema.parse(`vs_recovery_${RUN_ID}`);
const TRANSITION_STORE = vectorStoreIdSchema.parse(`vs_transition_${RUN_ID}`);
const FIRST_STORE = vectorStoreIdSchema.parse(`vs_first_${RUN_ID}`);
const REPLACEMENT_STORE = vectorStoreIdSchema.parse(`vs_next_${RUN_ID}`);
const CHECKSUM = sha256ChecksumSchema.parse("b".repeat(64));
const NOW = new Date("2026-08-26T20:00:00.000Z");
const TRANSITION_CONFIG: OpenAIRetrievalConfig = {
  apiKey: Redacted.make("sk-db-test"),
  environment: ENVIRONMENT,
  vectorStoreId: TRANSITION_STORE,
};
const PROFILE: ImageVisualProfile = {
  visibleText: [],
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
  uncertaintyNotes: [],
};

const db = getDatabase();
const projections = createRetrievalProjectionDao(db);
const candidates = createRetrievalCandidateDao(db);
let ownerUserId = "";
let sourceAssetId = "";
let replacementAssetId = "";
let representationId: ImageRepresentationId = imageRepresentationIdSchema.parse(
  "00000000-0000-4000-8000-000000000000",
);

async function insertApprovedAsset(filename: string): Promise<string> {
  const rows = await db
    .insert(assets)
    .values({
      createdByUserId: ownerUserId,
      purpose: "library_reference",
      originalFilename: filename,
      contentType: "image/png",
      sizeInBytes: 4096,
      processingStatus: "ready",
      checksumSha256: CHECKSUM,
      referenceStatus: "approved",
      retentionClass: "permanent",
      approvedAt: NOW,
      approvedByUserId: ownerUserId,
    })
    .returning({ id: assets.id });
  const row = rows[0];
  if (row === undefined) throw new Error("expected an approved test asset");
  return row.id;
}

beforeAll(async () => {
  const userRows = await db
    .insert(users)
    .values({
      clerkUserId: CLERK_USER_ID,
      email: `${CLERK_USER_ID}@example.test`,
    })
    .returning({ id: users.id });
  const user = userRows[0];
  if (user === undefined) throw new Error("expected a retrieval test user");
  ownerUserId = user.id;
  sourceAssetId = await insertApprovedAsset("retrieval-source.png");
  replacementAssetId = await insertApprovedAsset("retrieval-replacement.png");
  const representationRows = await db
    .insert(assetImageRepresentations)
    .values({
      assetId: sourceAssetId,
      kind: CURRENT_IMAGE_REPRESENTATION.kind,
      sourceChecksumSha256: CHECKSUM,
      representationVersion: CURRENT_IMAGE_REPRESENTATION.representationVersion,
      schemaVersion: CURRENT_IMAGE_REPRESENTATION.schemaVersion,
      promptVersion: CURRENT_IMAGE_REPRESENTATION.promptVersion,
      modelRouteVersion: CURRENT_IMAGE_REPRESENTATION.modelRouteVersion,
      model: "db-test-model",
      profile: PROFILE,
      searchableMarkdown: "# Derived visual profile\n\nProduct bottle.",
      providerResponseId: `resp_${RUN_ID}`,
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    })
    .returning({ id: assetImageRepresentations.id });
  const representation = representationRows[0];
  if (representation === undefined) {
    throw new Error("expected a retrieval test representation");
  }
  representationId = representation.id;
});

afterAll(async () => {
  await db
    .delete(auditEvents)
    .where(
      or(
        eq(auditEvents.actorUserId, ownerUserId),
        and(
          eq(auditEvents.targetType, "asset"),
          inArray(auditEvents.targetId, [sourceAssetId, replacementAssetId]),
        ),
      ),
    );
  const projectionRows = await db
    .select({ id: assetRetrievalProjections.id })
    .from(assetRetrievalProjections)
    .where(eq(assetRetrievalProjections.representationId, representationId));
  const projectionIds = projectionRows.map((row) => row.id);
  if (projectionIds.length > 0) {
    await db
      .delete(assetRetrievalProjectionOperations)
      .where(
        inArray(assetRetrievalProjectionOperations.projectionId, projectionIds),
      );
    await db
      .delete(assetRetrievalProjections)
      .where(inArray(assetRetrievalProjections.id, projectionIds));
  }
  await db
    .delete(assetImageRepresentations)
    .where(eq(assetImageRepresentations.id, representationId));
  await db
    .update(assets)
    .set({ referenceStatus: "approved", supersededByAssetId: null })
    .where(eq(assets.id, sourceAssetId));
  await db
    .delete(assets)
    .where(inArray(assets.id, [sourceAssetId, replacementAssetId]));
  await db.delete(users).where(eq(users.id, ownerUserId));
});

async function projectionForStore(
  vectorStoreId: VectorStoreId,
): Promise<AssetRetrievalProjection> {
  const rows = await db
    .select()
    .from(assetRetrievalProjections)
    .where(
      and(
        eq(assetRetrievalProjections.representationId, representationId),
        eq(assetRetrievalProjections.vectorStoreId, vectorStoreId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (row === undefined) throw new Error("expected a retrieval projection");
  return row;
}

async function settlePresent(input: {
  readonly projectionId: RetrievalProjectionId;
  readonly providerFileId: string;
  readonly attemptedAt: Date;
}): Promise<void> {
  const claimed = await projections.claim({
    projectionId: input.projectionId,
    attemptedAt: input.attemptedAt,
    claimedBefore: new Date(input.attemptedAt.getTime() - 60_000),
    retryFailedBefore: new Date(
      input.attemptedAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
    ),
    maxAttempts: 5,
  });
  expect(claimed.status).toBe("claimed");
  if (claimed.status !== "claimed")
    throw new Error("expected claimed projection");

  const create = await projections.prepareOperation({
    projectionId: input.projectionId,
    claimId: claimed.work.claimId,
    kind: "create_file",
  });
  await expect(
    projections.prepareOperation({
      projectionId: input.projectionId,
      claimId: claimed.work.claimId,
      kind: "create_file",
    }),
  ).resolves.toEqual(create);
  expect(
    await projections.recordFileCreated({
      projectionId: input.projectionId,
      claimId: claimed.work.claimId,
      operationId: create.id,
      providerFileId: input.providerFileId,
    }),
  ).toBe(true);

  const attach = await projections.prepareOperation({
    projectionId: input.projectionId,
    claimId: claimed.work.claimId,
    kind: "attach_file",
    providerFileId: input.providerFileId,
  });
  expect(
    await projections.recordAttached({
      projectionId: input.projectionId,
      claimId: claimed.work.claimId,
      operationId: attach.id,
      providerFileId: input.providerFileId,
      providerVectorStoreFileId: input.providerFileId,
      ingestionStatus: "in_progress",
    }),
  ).toBe(true);
  expect(
    await projections.recordReady({
      projectionId: input.projectionId,
      claimId: claimed.work.claimId,
      ingestionStatus: "completed",
    }),
  ).toBe(true);
}

async function settleAbsent(
  projectionId: RetrievalProjectionId,
  attemptedAt: Date,
): Promise<void> {
  const claimed = await projections.claim({
    projectionId,
    attemptedAt,
    claimedBefore: new Date(attemptedAt.getTime() - 60_000),
    retryFailedBefore: new Date(
      attemptedAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
    ),
    maxAttempts: 5,
  });
  expect(claimed.status).toBe("claimed");
  if (claimed.status !== "claimed") throw new Error("expected removal claim");
  const detach = await projections.prepareOperation({
    projectionId,
    claimId: claimed.work.claimId,
    kind: "detach_file",
    providerFileId: requiredProviderId(claimed.work.providerFileId),
    providerVectorStoreFileId: requiredProviderId(
      claimed.work.providerVectorStoreFileId,
    ),
  });
  const remove = await projections.prepareOperation({
    projectionId,
    claimId: claimed.work.claimId,
    kind: "delete_file",
    providerFileId: requiredProviderId(claimed.work.providerFileId),
  });
  expect(
    await projections.recordAbsent({
      projectionId,
      claimId: claimed.work.claimId,
      detachOperationId: detach.id,
      deleteOperationId: remove.id,
    }),
  ).toBe(true);
}

function requiredProviderId(value: string | null): string {
  if (value === null) throw new Error("expected a provider object to remove");
  return value;
}

describe("retrieval projection persistence", () => {
  it("bounds failed recovery episodes without spending attempts on indexing", async () => {
    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: RECOVERY_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 1, markedAbsent: 0 });
    const recovery = await projectionForStore(RECOVERY_STORE);
    const providerFileId = `file_recovery_${RUN_ID}`;
    const startedAt = new Date(NOW.getTime() - 60 * 60_000);

    const initial = await projections.claim({
      projectionId: recovery.id,
      attemptedAt: startedAt,
      claimedBefore: new Date(startedAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        startedAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(initial.status).toBe("claimed");
    if (initial.status !== "claimed") throw new Error("expected initial claim");
    const create = await projections.prepareOperation({
      projectionId: recovery.id,
      claimId: initial.work.claimId,
      kind: "create_file",
    });
    expect(
      await projections.recordFileCreated({
        projectionId: recovery.id,
        claimId: initial.work.claimId,
        operationId: create.id,
        providerFileId,
      }),
    ).toBe(true);
    const attach = await projections.prepareOperation({
      projectionId: recovery.id,
      claimId: initial.work.claimId,
      kind: "attach_file",
      providerFileId,
    });
    expect(
      await projections.recordAttached({
        projectionId: recovery.id,
        claimId: initial.work.claimId,
        operationId: attach.id,
        providerFileId,
        providerVectorStoreFileId: providerFileId,
        ingestionStatus: "in_progress",
      }),
    ).toBe(true);
    expect(
      await projections.recordIndexing({
        projectionId: recovery.id,
        claimId: initial.work.claimId,
        ingestionStatus: "in_progress",
      }),
    ).toBe(true);

    for (let poll = 1; poll <= 6; poll += 1) {
      const attemptedAt = new Date(startedAt.getTime() + poll * 60_000);
      const claimed = await projections.claim({
        projectionId: recovery.id,
        attemptedAt,
        claimedBefore: new Date(attemptedAt.getTime() - 60_000),
        retryFailedBefore: new Date(
          attemptedAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
        ),
        maxAttempts: 5,
      });
      expect(claimed.status).toBe("claimed");
      if (claimed.status !== "claimed") {
        throw new Error("expected indexing poll claim");
      }
      expect(claimed.work.attemptCount).toBe(1);
      expect(
        await projections.recordIndexing({
          projectionId: recovery.id,
          claimId: claimed.work.claimId,
          ingestionStatus: "in_progress",
        }),
      ).toBe(true);
    }

    const readyAt = new Date(startedAt.getTime() + 7 * 60_000);
    const readyClaim = await projections.claim({
      projectionId: recovery.id,
      attemptedAt: readyAt,
      claimedBefore: new Date(readyAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        readyAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(readyClaim.status).toBe("claimed");
    if (readyClaim.status !== "claimed")
      throw new Error("expected ready claim");
    expect(
      await projections.recordReady({
        projectionId: recovery.id,
        claimId: readyClaim.work.claimId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);
    expect(await projectionForStore(RECOVERY_STORE)).toMatchObject({
      status: "ready",
      attemptCount: 0,
      lastAttemptAt: null,
    });

    const observedRecovery = (
      await projections.listInventory({ environment: ENVIRONMENT })
    ).find((projection) => projection.projectionId === recovery.id);
    if (observedRecovery === undefined) {
      throw new Error("expected provider state to repair");
    }
    await expect(
      projections.beginProviderRepair({
        projectionId: recovery.id,
        fileMissing: false,
        expectedProviderFileId: providerFileId,
        expectedProviderVectorStoreFileId: providerFileId,
        expectedStateVersion: observedRecovery.stateVersion,
      }),
    ).resolves.toBe(true);
    await expect(
      projections.beginProviderRepair({
        projectionId: recovery.id,
        fileMissing: false,
        expectedProviderFileId: providerFileId,
        expectedProviderVectorStoreFileId: providerFileId,
        expectedStateVersion: observedRecovery.stateVersion,
      }),
    ).resolves.toBe(false);
    expect(await projectionForStore(RECOVERY_STORE)).toMatchObject({
      status: "pending",
      providerFileId,
      providerVectorStoreFileId: null,
      attemptCount: 0,
      lastAttemptAt: null,
    });
    const repairAt = new Date(startedAt.getTime() + 8 * 60_000);
    const repair = await projections.claim({
      projectionId: recovery.id,
      attemptedAt: repairAt,
      claimedBefore: new Date(repairAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        repairAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(repair.status).toBe("claimed");
    if (repair.status !== "claimed") throw new Error("expected repair claim");
    expect(repair.work).toMatchObject({ status: "attaching", attemptCount: 1 });
    const reattach = await projections.prepareOperation({
      projectionId: recovery.id,
      claimId: repair.work.claimId,
      kind: "attach_file",
      providerFileId,
    });
    expect(
      await projections.recordAttached({
        projectionId: recovery.id,
        claimId: repair.work.claimId,
        operationId: reattach.id,
        providerFileId,
        providerVectorStoreFileId: providerFileId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);
    expect(
      await projections.recordReady({
        projectionId: recovery.id,
        claimId: repair.work.claimId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);

    const exhaust = async (episodeAt: Date): Promise<Date> => {
      await db
        .update(assetRetrievalProjections)
        .set({
          status: "indexing",
          providerIngestionStatus: "in_progress",
          attemptCount: 0,
          lastAttemptAt: null,
          lastErrorCode: null,
        })
        .where(eq(assetRetrievalProjections.id, recovery.id));
      let lastAttemptAt = episodeAt;
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        lastAttemptAt = new Date(episodeAt.getTime() + (attempt - 1) * 60_000);
        const claimed = await projections.claim({
          projectionId: recovery.id,
          attemptedAt: lastAttemptAt,
          claimedBefore: new Date(lastAttemptAt.getTime() - 60_000),
          retryFailedBefore: new Date(
            lastAttemptAt.getTime() -
              RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
          ),
          maxAttempts: 5,
        });
        expect(claimed.status).toBe("claimed");
        if (claimed.status !== "claimed") {
          throw new Error("expected failure-episode claim");
        }
        expect(claimed.work.attemptCount).toBe(attempt);
        await projections.recordFailure({
          projectionId: recovery.id,
          claimId: claimed.work.claimId,
          errorCode: "provider_transport",
          terminal: false,
        });
      }
      const exhaustedAt = new Date(lastAttemptAt.getTime() + 60_000);
      const exhausted = await projections.claim({
        projectionId: recovery.id,
        attemptedAt: exhaustedAt,
        claimedBefore: new Date(lastAttemptAt.getTime()),
        retryFailedBefore: new Date(
          lastAttemptAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
        ),
        maxAttempts: 5,
      });
      expect(exhausted.status).toBe("failed");
      expect(await projectionForStore(RECOVERY_STORE)).toMatchObject({
        status: "failed",
        attemptCount: 5,
        lastAttemptAt: exhaustedAt,
        lastErrorCode: "attempts_exhausted",
      });
      return exhaustedAt;
    };

    const firstExhaustedAt = await exhaust(
      new Date(startedAt.getTime() + 9 * 60_000),
    );
    await expect(
      projections.listSyncCandidates({
        environment: ENVIRONMENT,
        limit: 10,
        claimedBefore: new Date(firstExhaustedAt.getTime() + 60_000),
        retryFailedBefore: firstExhaustedAt,
      }),
    ).resolves.not.toContain(recovery.id);
    const recoveryAt = new Date(
      firstExhaustedAt.getTime() +
        RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS +
        60_000,
    );
    await expect(
      projections.listSyncCandidates({
        environment: ENVIRONMENT,
        limit: 10,
        claimedBefore: recoveryAt,
        retryFailedBefore: new Date(
          recoveryAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
        ),
      }),
    ).resolves.toContain(recovery.id);
    const recovered = await projections.claim({
      projectionId: recovery.id,
      attemptedAt: recoveryAt,
      claimedBefore: new Date(recoveryAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        recoveryAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(recovered.status).toBe("claimed");
    if (recovered.status !== "claimed") {
      throw new Error("expected cooldown recovery claim");
    }
    expect(recovered.work.attemptCount).toBe(1);
    expect(
      await projections.recordReady({
        projectionId: recovery.id,
        claimId: recovered.work.claimId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);

    await exhaust(new Date(recoveryAt.getTime() + 60_000));
    await expect(
      projections.requestAssetAbsent({
        assetId: sourceAssetId,
        environment: ENVIRONMENT,
      }),
    ).resolves.toContain(recovery.id);
    expect(await projectionForStore(RECOVERY_STORE)).toMatchObject({
      desiredState: "absent",
      status: "pending",
      attemptCount: 0,
      lastAttemptAt: null,
    });
    await settleAbsent(
      recovery.id,
      new Date(recoveryAt.getTime() + 10 * 60_000),
    );
    expect(await projectionForStore(RECOVERY_STORE)).toMatchObject({
      desiredState: "absent",
      status: "absent",
      attemptCount: 0,
      lastAttemptAt: null,
    });

    await db
      .delete(assetRetrievalProjectionOperations)
      .where(eq(assetRetrievalProjectionOperations.projectionId, recovery.id));
    await db
      .delete(assetRetrievalProjections)
      .where(eq(assetRetrievalProjections.id, recovery.id));
  });

  it("owns retry resets in provider and desired-state transitions", async () => {
    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: TRANSITION_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 1, markedAbsent: 0 });
    const transition = await projectionForStore(TRANSITION_STORE);
    const providerFileId = `file_transition_${RUN_ID}`;
    await settlePresent({
      projectionId: transition.id,
      providerFileId,
      attemptedAt: new Date(NOW.getTime() - 30 * 60_000),
    });

    let providerAttachments: ProviderVectorStoreFile[] = [
      {
        id: providerFileId,
        vectorStoreId: TRANSITION_STORE,
        status: "completed",
        failureCode: null,
        attributes: {
          [RETRIEVAL_ATTRIBUTE_KEYS.environment]: ENVIRONMENT,
          [RETRIEVAL_ATTRIBUTE_KEYS.projectionId]: transition.id,
          [RETRIEVAL_ATTRIBUTE_KEYS.assetId]: replacementAssetId,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationId]: representationId,
          [RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum]: CHECKSUM,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationVersion]:
            CURRENT_IMAGE_REPRESENTATION.representationVersion,
          [RETRIEVAL_ATTRIBUTE_KEYS.purpose]: "library_reference",
          [RETRIEVAL_ATTRIBUTE_KEYS.approvalState]: "approved",
        },
      },
    ];
    let failAttachment = false;
    const provider: OpenAIRetrievalGateway = {
      listFiles: vi.fn(async () => [
        {
          id: providerFileId,
          filename: `transition-${RUN_ID}.md`,
          purpose: "user_data",
          createdAt: 1,
        },
      ]),
      listVectorStoreFiles: vi.fn(async () => [...providerAttachments]),
      createFile: vi.fn(async () => ({
        id: providerFileId,
        filename: `transition-${RUN_ID}.md`,
        purpose: "user_data",
        createdAt: 1,
      })),
      attachFile: vi.fn(async (input) => {
        if (failAttachment) {
          throw new OpenAIRetrievalError({
            classification: "transient",
            code: "provider_transport",
            message: "The provider connection failed.",
          });
        }
        const attached: ProviderVectorStoreFile = {
          id: input.fileId,
          vectorStoreId: input.vectorStoreId,
          status: "completed",
          failureCode: null,
          attributes: input.attributes,
        };
        providerAttachments = [attached];
        return attached;
      }),
      retrieveVectorStoreFile: vi.fn(async () => undefined),
      detachFile: vi.fn(async (input) => {
        providerAttachments = providerAttachments.filter(
          (attachment) =>
            attachment.vectorStoreId !== input.vectorStoreId ||
            attachment.id !== input.fileId,
        );
      }),
      deleteFile: vi.fn(async () => undefined),
      search: vi.fn(async () => []),
    };
    const synchronizer = createRetrievalProjectionSynchronizer({
      dao: projections,
      provider,
      config: TRANSITION_CONFIG,
    });

    await expect(
      runRetrievalProjectionReconciliation({
        dao: projections,
        synchronizer,
        coordinates: TRANSITION_CONFIG,
        limit: 10,
      }),
    ).resolves.toMatchObject({ synchronized: 1, missing: 1, excess: 0 });
    expect(provider.detachFile).toHaveBeenCalledTimes(1);
    expect(provider.attachFile).toHaveBeenCalledTimes(1);
    expect(await projectionForStore(TRANSITION_STORE)).toMatchObject({
      status: "ready",
      providerFileId,
      providerVectorStoreFileId: providerFileId,
      attemptCount: 0,
    });

    providerAttachments = [];
    failAttachment = true;
    vi.mocked(provider.attachFile).mockClear();
    vi.mocked(provider.detachFile).mockClear();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        runRetrievalProjectionReconciliation({
          dao: projections,
          synchronizer,
          coordinates: TRANSITION_CONFIG,
          limit: 10,
        }),
      ).rejects.toMatchObject({
        _tag: "RetrievalProjectionError",
        code: "provider_transport",
      } satisfies Partial<RetrievalProjectionError>);
      expect(await projectionForStore(TRANSITION_STORE)).toMatchObject({
        desiredState: "present",
        status: "pending",
        providerFileId,
        providerVectorStoreFileId: null,
        attemptCount: attempt,
      });
    }
    await expect(
      runRetrievalProjectionReconciliation({
        dao: projections,
        synchronizer,
        coordinates: TRANSITION_CONFIG,
        limit: 10,
      }),
    ).resolves.toMatchObject({ synchronized: 1, missing: 0 });
    expect(provider.attachFile).toHaveBeenCalledTimes(5);
    const attachmentExhausted = await projectionForStore(TRANSITION_STORE);
    expect(attachmentExhausted).toMatchObject({
      status: "failed",
      attemptCount: 5,
      lastErrorCode: "attempts_exhausted",
    });
    await expect(
      candidates.lookupExactCandidate({ assetId: sourceAssetId }),
    ).resolves.toMatchObject({ assetId: sourceAssetId, score: null });
    if (attachmentExhausted.lastAttemptAt === null) {
      throw new Error("expected attachment exhaustion timestamp");
    }

    const repairAt = new Date(
      attachmentExhausted.lastAttemptAt.getTime() +
        RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS +
        60_000,
    );
    const repair = await projections.claim({
      projectionId: transition.id,
      attemptedAt: repairAt,
      claimedBefore: new Date(repairAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        repairAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(repair.status).toBe("claimed");
    if (repair.status !== "claimed") {
      throw new Error("expected attachment cooldown claim");
    }
    expect(repair.work).toMatchObject({ status: "attaching", attemptCount: 1 });
    const attach = await projections.prepareOperation({
      projectionId: transition.id,
      claimId: repair.work.claimId,
      kind: "attach_file",
      providerFileId,
    });
    expect(
      await projections.recordAttached({
        projectionId: transition.id,
        claimId: repair.work.claimId,
        operationId: attach.id,
        providerFileId,
        providerVectorStoreFileId: providerFileId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);
    expect(
      await projections.recordReady({
        projectionId: transition.id,
        claimId: repair.work.claimId,
        ingestionStatus: "completed",
      }),
    ).toBe(true);

    vi.mocked(provider.detachFile).mockClear();
    vi.mocked(provider.deleteFile).mockClear();
    vi.mocked(provider.deleteFile).mockRejectedValue(
      new OpenAIRetrievalError({
        classification: "transient",
        code: "provider_transport",
        message: "The provider connection failed.",
      }),
    );
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        projections.requestAssetAbsent({
          assetId: sourceAssetId,
          environment: ENVIRONMENT,
        }),
      ).resolves.toContain(transition.id);
      await expect(
        synchronizer.syncProjection({
          projectionId: transition.id,
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({
        _tag: "RetrievalProjectionError",
        code: "provider_transport",
      } satisfies Partial<RetrievalProjectionError>);
      expect(await projectionForStore(TRANSITION_STORE)).toMatchObject({
        desiredState: "absent",
        status: "pending",
        attemptCount: attempt,
      });
    }
    await expect(
      projections.requestAssetAbsent({
        assetId: sourceAssetId,
        environment: ENVIRONMENT,
      }),
    ).resolves.toContain(transition.id);
    await expect(
      synchronizer.syncProjection({
        projectionId: transition.id,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("skipped");
    expect(provider.detachFile).toHaveBeenCalledTimes(5);
    expect(provider.deleteFile).toHaveBeenCalledTimes(5);
    const removalExhausted = await projectionForStore(TRANSITION_STORE);
    expect(removalExhausted).toMatchObject({
      desiredState: "absent",
      status: "failed",
      attemptCount: 5,
      lastErrorCode: "attempts_exhausted",
    });
    if (removalExhausted.lastAttemptAt === null) {
      throw new Error("expected removal exhaustion timestamp");
    }

    const removalRetryAt = new Date(
      removalExhausted.lastAttemptAt.getTime() +
        RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS +
        60_000,
    );
    const removal = await projections.claim({
      projectionId: transition.id,
      attemptedAt: removalRetryAt,
      claimedBefore: new Date(removalRetryAt.getTime() - 60_000),
      retryFailedBefore: new Date(
        removalRetryAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
      ),
      maxAttempts: 5,
    });
    expect(removal.status).toBe("claimed");
    if (removal.status !== "claimed") {
      throw new Error("expected removal cooldown claim");
    }
    expect(removal.work).toMatchObject({ status: "removing", attemptCount: 1 });
    const detach = await projections.prepareOperation({
      projectionId: transition.id,
      claimId: removal.work.claimId,
      kind: "detach_file",
      providerFileId,
      providerVectorStoreFileId: providerFileId,
    });
    const remove = await projections.prepareOperation({
      projectionId: transition.id,
      claimId: removal.work.claimId,
      kind: "delete_file",
      providerFileId,
    });
    expect(
      await projections.recordAbsent({
        projectionId: transition.id,
        claimId: removal.work.claimId,
        detachOperationId: detach.id,
        deleteOperationId: remove.id,
      }),
    ).toBe(true);
    expect(await projectionForStore(TRANSITION_STORE)).toMatchObject({
      desiredState: "absent",
      status: "absent",
      attemptCount: 0,
      lastAttemptAt: null,
    });

    await db
      .delete(assetRetrievalProjectionOperations)
      .where(
        eq(assetRetrievalProjectionOperations.projectionId, transition.id),
      );
    await db
      .delete(assetRetrievalProjections)
      .where(eq(assetRetrievalProjections.id, transition.id));
  });

  it("converges approval, store replacement, retrieval, and supersession", async () => {
    await expect(
      db.insert(assetRetrievalProjections).values({
        representationId,
        environment: ENVIRONMENT,
        vectorStoreId: vectorStoreIdSchema.parse(`vs_invalid_${RUN_ID}`),
        status: "ready",
      }),
    ).rejects.toThrow();

    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: FIRST_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 1, markedAbsent: 0 });
    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: FIRST_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 0, markedAbsent: 0 });

    const first = await projectionForStore(FIRST_STORE);
    await expect(
      candidates.lookupExactCandidate({ assetId: sourceAssetId }),
    ).resolves.toMatchObject({ assetId: sourceAssetId, score: null });
    await settlePresent({
      projectionId: first.id,
      providerFileId: `file_first_${RUN_ID}`,
      attemptedAt: NOW,
    });

    const authorized = await candidates.reauthorizeSemanticCandidates({
      environment: ENVIRONMENT,
      vectorStoreId: FIRST_STORE,
      hints: [
        {
          providerFileId: `file_first_${RUN_ID}`,
          assetId: sourceAssetId,
          representationId: first.representationId,
          sourceChecksumSha256: CHECKSUM,
          representationVersion:
            CURRENT_IMAGE_REPRESENTATION.representationVersion,
          score: 0.91,
        },
        {
          providerFileId: `file_first_${RUN_ID}`,
          assetId: replacementAssetId,
          representationId: first.representationId,
          sourceChecksumSha256: CHECKSUM,
          representationVersion:
            CURRENT_IMAGE_REPRESENTATION.representationVersion,
          score: 1,
        },
      ],
    });
    expect(authorized).toEqual([
      {
        assetId: sourceAssetId,
        representationId: first.representationId,
        sourceChecksumSha256: CHECKSUM,
        score: 0.91,
      },
    ]);
    await expect(
      candidates.lookupExactCandidate({ assetId: sourceAssetId }),
    ).resolves.toMatchObject({ assetId: sourceAssetId, score: null });

    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: REPLACEMENT_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 1, markedAbsent: 1 });
    const replacementProjection = await projectionForStore(REPLACEMENT_STORE);
    await settlePresent({
      projectionId: replacementProjection.id,
      providerFileId: `file_next_${RUN_ID}`,
      attemptedAt: new Date(NOW.getTime() + 1_000),
    });
    await expect(
      candidates.lookupExactCandidate({ assetId: sourceAssetId }),
    ).resolves.toMatchObject({ assetId: sourceAssetId, score: null });

    await db
      .update(assets)
      .set({
        referenceStatus: "superseded",
        supersededByAssetId: replacementAssetId,
      })
      .where(eq(assets.id, sourceAssetId));
    await expect(
      projections.reconcileDesired({
        environment: ENVIRONMENT,
        vectorStoreId: REPLACEMENT_STORE,
        limit: 10,
      }),
    ).resolves.toEqual({ created: 0, markedAbsent: 1 });
    await expect(
      candidates.lookupExactCandidate({ assetId: sourceAssetId }),
    ).resolves.toBeUndefined();

    await settleAbsent(first.id, new Date(NOW.getTime() + 2_000));
    await settleAbsent(
      replacementProjection.id,
      new Date(NOW.getTime() + 3_000),
    );
    expect(
      await db
        .select({
          desiredState: assetRetrievalProjections.desiredState,
          status: assetRetrievalProjections.status,
          providerFileId: assetRetrievalProjections.providerFileId,
        })
        .from(assetRetrievalProjections)
        .where(
          eq(assetRetrievalProjections.representationId, representationId),
        ),
    ).toEqual([
      { desiredState: "absent", status: "absent", providerFileId: null },
      { desiredState: "absent", status: "absent", providerFileId: null },
    ]);
  });
});
