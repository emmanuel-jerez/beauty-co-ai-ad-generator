import { and, count, eq, gte, inArray, isNull } from "drizzle-orm";

import { recordAuditEvent } from "~/lib/audit/audit.server";
import { hasAccessScope } from "~/lib/auth/access-scopes";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Database, DatabaseTransaction } from "~/lib/db/client.server";
import {
  assets,
  audiences,
  blobUploadIntents,
  funnels,
  generationPolicies,
  generationSources,
  generationWorkflows,
  products,
  users,
} from "~/lib/db/schema";
import { outboxIdempotencyKey } from "~/lib/outbox/idempotency";
import { enqueueOutboxEvent } from "~/lib/outbox/outbox.server";
import {
  GENERATION_RUN_REQUESTED_EVENT_TYPE,
  generationRequestSubmissionSchema,
  generationWorkflowIdSchema,
  type GenerationRequestSubmission,
  type GenerationSourceSelection,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import {
  generationPolicyConfigSchema,
  type GenerationPolicyConfig,
} from "~/schemas/generation-config";
import type { OutboxEventId } from "~/schemas/outbox";

import { GenerationRequestFormRefusal } from "./request-refusal.server";

const MILLISECONDS_PER_DAY = 86_400_000;

export interface CommittedGenerationRequest {
  readonly workflowId: GenerationWorkflowId;
  readonly launchOutboxEventId: OutboxEventId;
}

/** Commit the request, exact sources, actor, audit, and launch event atomically. */
export async function commitGenerationRequest(
  db: Database,
  auth: AccessAuthContext,
  input: unknown,
  now: Date,
): Promise<CommittedGenerationRequest> {
  if (!hasAccessScope(auth.scopes, "creator")) {
    throw new Response("Creator access is required to start generation.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const request = generationRequestSubmissionSchema.parse(input);
  return db.transaction(async (tx) => {
    await lockRequestBudget(tx, auth.userId);
    const policy = await activePolicy(tx);
    await enforceBudget(tx, auth.userId, request, policy, now);
    await requireActiveContext(tx, request);

    const workflowId = generationWorkflowIdSchema.parse(crypto.randomUUID());
    const outbox = await enqueueOutboxEvent(tx, {
      eventType: GENERATION_RUN_REQUESTED_EVENT_TYPE,
      idempotencyKey: outboxIdempotencyKey({
        eventType: GENERATION_RUN_REQUESTED_EVENT_TYPE,
        parts: [workflowId],
      }),
      payload: {
        workflowId,
        continuation: {
          clerkUserId: auth.clerkUserId,
          clerkSessionId: auth.clerkSessionId,
        },
      },
    });
    if (outbox.status !== "enqueued") {
      throw new Error(
        "A new generation workflow collided with an outbox identity.",
      );
    }

    await tx.insert(generationWorkflows).values({
      id: workflowId,
      createdByUserId: auth.userId,
      deliverableKind: request.briefContext.deliverableKind,
      productId: request.productId,
      audienceId: request.audienceId,
      funnelId: request.funnelId,
      briefContext: request.briefContext,
      creatorBriefDeadlineAt:
        request.briefContext.deliverableKind === "creator_brief"
          ? new Date(request.briefContext.deadlineAt)
          : null,
      launchOutboxEventId: outbox.event.id,
    });
    await persistSources(tx, auth, workflowId, request.sources, policy, now);
    await recordAuditEvent(tx, {
      actor: { kind: "user", userId: auth.userId },
      action: "generation.workflow.requested",
      targetType: "generation_workflow",
      targetId: workflowId,
      metadata: {
        deliverableKind: request.briefContext.deliverableKind,
        productId: request.productId,
        audienceId: request.audienceId,
        funnelId: request.funnelId,
        sourceCount: request.sources.length,
        launchEventId: outbox.event.id,
      },
    });
    return {
      workflowId,
      launchOutboxEventId: outbox.event.id,
    };
  });
}

async function lockRequestBudget(
  tx: DatabaseTransaction,
  userId: string,
): Promise<void> {
  // The budget count and insertion must be one serialized decision per user.
  // Without this lock, concurrent transactions can both observe capacity and
  // each commit a workflow over the configured ceiling.
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
    .for("update");
  if (rows.length !== 1) {
    throw new Response("The generation requester no longer exists.", {
      status: 403,
    });
  }
}

async function activePolicy(
  tx: DatabaseTransaction,
): Promise<GenerationPolicyConfig> {
  const rows = await tx
    .select({ config: generationPolicies.config })
    .from(generationPolicies)
    .where(eq(generationPolicies.status, "active"))
    .limit(2)
    .for("share");
  if (rows.length !== 1) {
    throw new Response("Generation has no single active policy.", {
      status: 409,
    });
  }
  const parsed = generationPolicyConfigSchema.safeParse(rows[0]?.config);
  if (!parsed.success) {
    throw new Response("The active generation policy is invalid.", {
      status: 409,
    });
  }
  return parsed.data;
}

async function enforceBudget(
  tx: DatabaseTransaction,
  userId: string,
  request: GenerationRequestSubmission,
  policy: GenerationPolicyConfig,
  now: Date,
): Promise<void> {
  if (
    (request.briefContext.deliverableKind === "tof_ad" ||
      request.briefContext.deliverableKind === "bof_ad") &&
    request.briefContext.quantity > policy.quantity.maximumItemsPerRequest
  ) {
    throw new GenerationRequestFormRefusal(
      "The requested quantity exceeds the active policy.",
      {
        status: 409,
        issues: ["quantity: exceeds the active policy"],
      },
    );
  }
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const [activeRows, dailyRows] = await Promise.all([
    tx
      .select({ value: count() })
      .from(generationWorkflows)
      .where(
        and(
          eq(generationWorkflows.createdByUserId, userId),
          inArray(generationWorkflows.status, [
            "queued",
            "running",
            "cancel-requested",
          ]),
        ),
      ),
    tx
      .select({ value: count() })
      .from(generationWorkflows)
      .where(
        and(
          eq(generationWorkflows.createdByUserId, userId),
          gte(generationWorkflows.createdAt, dayStart),
        ),
      ),
  ]);
  if (
    (activeRows[0]?.value ?? 0) >= policy.budgets.perUserConcurrentWorkflows
  ) {
    throw new GenerationRequestFormRefusal(
      "The active generation concurrency limit is reached.",
      { status: 429 },
    );
  }
  if ((dailyRows[0]?.value ?? 0) >= policy.budgets.perUserDailyWorkflows) {
    throw new GenerationRequestFormRefusal(
      "The daily generation limit is reached.",
      { status: 429 },
    );
  }
}

async function requireActiveContext(
  tx: DatabaseTransaction,
  request: GenerationRequestSubmission,
): Promise<void> {
  const [productRows, audienceRows, funnelRows] = await Promise.all([
    tx
      .select({ id: products.id })
      .from(products)
      .where(
        and(eq(products.id, request.productId), eq(products.status, "active")),
      )
      .limit(1)
      .for("share"),
    tx
      .select({ id: audiences.id })
      .from(audiences)
      .where(
        and(
          eq(audiences.id, request.audienceId),
          eq(audiences.status, "active"),
        ),
      )
      .limit(1)
      .for("share"),
    tx
      .select({ id: funnels.id })
      .from(funnels)
      .where(
        and(eq(funnels.id, request.funnelId), eq(funnels.status, "active")),
      )
      .limit(1)
      .for("share"),
  ]);
  const issues = [
    ...(productRows.length === 1 ? [] : ["productId: must still be active"]),
    ...(audienceRows.length === 1 ? [] : ["audienceId: must still be active"]),
    ...(funnelRows.length === 1 ? [] : ["funnelId: must still be active"]),
  ];
  if (issues.length > 0) {
    throw new GenerationRequestFormRefusal(
      "Product, audience, and funnel must still be active.",
      { status: 409, issues },
    );
  }
}

async function persistSources(
  tx: DatabaseTransaction,
  auth: AccessAuthContext,
  workflowId: GenerationWorkflowId,
  selections: readonly GenerationSourceSelection[],
  policy: GenerationPolicyConfig,
  now: Date,
): Promise<void> {
  for (const source of selections) {
    if (source.kind === "pasted_text") {
      await tx.insert(generationSources).values({
        generationWorkflowId: workflowId,
        kind: source.kind,
        purpose: source.purpose,
        selectionMethod: "exact",
        pastedText: source.text,
      });
      continue;
    }
    const workflowInputIntent =
      source.kind === "workflow_input"
        ? await lockWorkflowInputIntent(tx, source.assetId, now)
        : null;
    const rows = await tx
      .select({
        id: assets.id,
        ownerId: assets.createdByUserId,
        purpose: assets.purpose,
        processingStatus: assets.processingStatus,
        referenceStatus: assets.referenceStatus,
        retentionClass: assets.retentionClass,
        checksum: assets.checksumSha256,
        deletedAt: assets.deletedAt,
      })
      .from(assets)
      .where(eq(assets.id, source.assetId))
      .limit(1)
      .for("update");
    const asset = rows[0];
    if (asset === undefined) {
      throw new GenerationRequestFormRefusal(
        "A selected source no longer exists.",
        { status: 409, issues: ["sources: includes a missing source"] },
      );
    }
    const commonEligible =
      asset.processingStatus === "ready" &&
      asset.checksum !== null &&
      asset.deletedAt === null;
    const eligible =
      source.kind === "library_reference"
        ? commonEligible &&
          asset.purpose === "library_reference" &&
          asset.referenceStatus === "approved" &&
          asset.retentionClass === "permanent"
        : commonEligible &&
          asset.purpose === "workflow_input" &&
          asset.referenceStatus === "none" &&
          asset.retentionClass === "temporary" &&
          asset.ownerId === auth.userId;
    if (!eligible) {
      throw new GenerationRequestFormRefusal(
        "A selected source is no longer eligible for generation.",
        {
          status: 409,
          issues: ["sources: includes a source that is no longer eligible"],
        },
      );
    }
    if (source.kind === "workflow_input") {
      if (workflowInputIntent === null) {
        throw new Error("Workflow input intent lock was not acquired.");
      }
      const bindings = await tx
        .select({ id: generationSources.id })
        .from(generationSources)
        .where(eq(generationSources.assetId, source.assetId))
        .limit(1);
      if (bindings.length > 0) {
        throw new GenerationRequestFormRefusal(
          "A workflow upload is already scoped to another generation.",
          {
            status: 409,
            issues: ["sources: includes an upload already used by another run"],
          },
        );
      }
      const retainedUntil = new Date(
        now.getTime() +
          policy.retention.outputRetentionDays * MILLISECONDS_PER_DAY,
      );
      await tx
        .update(assets)
        .set({ expiresAt: retainedUntil })
        .where(and(eq(assets.id, source.assetId), isNull(assets.deletedAt)));
      const retainedIntents = await tx
        .update(blobUploadIntents)
        .set({ expiresAt: retainedUntil })
        .where(eq(blobUploadIntents.id, workflowInputIntent.id))
        .returning({ id: blobUploadIntents.id });
      if (retainedIntents.length !== 1) {
        throw new GenerationRequestFormRefusal(
          "The workflow upload retention could not be bound.",
          {
            status: 409,
            issues: ["sources: includes an upload that is no longer available"],
          },
        );
      }
    }
    await tx.insert(generationSources).values({
      generationWorkflowId: workflowId,
      kind: source.kind,
      purpose: source.purpose,
      selectionMethod:
        source.kind === "library_reference" ? source.selectionMethod : "exact",
      assetId: source.assetId,
      assetChecksumSha256: asset.checksum,
    });
  }
}

async function lockWorkflowInputIntent(
  tx: DatabaseTransaction,
  assetId: string,
  now: Date,
): Promise<{
  readonly id: (typeof blobUploadIntents.$inferSelect)["id"];
}> {
  // Storage expiry locks the upload intent before it changes the asset. Match
  // that order so either the generation binding extends retention first or an
  // already-claimed deletion wins; neither side can revive deleted bytes.
  const rows = await tx
    .select({
      id: blobUploadIntents.id,
      uploadedAt: blobUploadIntents.uploadedAt,
      expiresAt: blobUploadIntents.expiresAt,
      expiredAt: blobUploadIntents.expiredAt,
      expirationClaimId: blobUploadIntents.expirationClaimId,
    })
    .from(blobUploadIntents)
    .where(eq(blobUploadIntents.assetId, assetId))
    .limit(1)
    .for("update");
  const intent = rows[0];
  if (
    intent === undefined ||
    intent.uploadedAt === null ||
    intent.expiredAt !== null ||
    intent.expirationClaimId !== null ||
    intent.expiresAt <= now
  ) {
    throw new GenerationRequestFormRefusal(
      "The workflow upload is no longer available.",
      {
        status: 409,
        issues: ["sources: includes an upload that is no longer available"],
      },
    );
  }
  return { id: intent.id };
}
