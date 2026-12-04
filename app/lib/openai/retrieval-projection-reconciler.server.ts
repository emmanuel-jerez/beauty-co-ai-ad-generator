import type { OpenAIRetrievalConfig } from "./openai-env.server";
import type {
  OpenAIRetrievalGateway,
  ProviderAttributes,
  ProviderFile,
  ProviderVectorStoreFile,
} from "./openai-retrieval.types";
import { OpenAIRetrievalError } from "./retrieval-projection-errors.server";
import { RetrievalProjectionError } from "./retrieval-projection-errors.server";
import {
  RETRIEVAL_ATTRIBUTE_KEYS,
  RETRIEVAL_PROJECTION_CLAIM_TIMEOUT_MS,
  RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
  RETRIEVAL_PROJECTION_MAX_ATTEMPTS,
  RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS,
  RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT,
  parseRetrievalProjectionFilename,
  retrievalProjectionFilename,
} from "./retrieval-projection-policy";
import type {
  RetrievalProjectionCoordinates,
  RetrievalProjectionDao,
  RetrievalProjectionInventoryItem,
  RetrievalProjectionOperation,
  RetrievalProjectionWork,
} from "./retrieval-projection.types";
import type {
  RetrievalEnvironment,
  RetrievalProjectionId,
  RetrievalProjectionOperationId,
  VectorStoreId,
} from "~/schemas/retrieval-projection";
import { retrievalProjectionIdSchema } from "~/schemas/retrieval-projection";

export interface RetrievalProjectionSynchronizer {
  syncProjection(input: {
    readonly projectionId: RetrievalProjectionId;
    readonly signal: AbortSignal;
  }): Promise<"ready" | "indexing" | "absent" | "skipped">;
  reconcileProviderDrift(input: { readonly signal: AbortSignal }): Promise<{
    readonly missing: number;
    readonly excess: number;
    readonly orphanFiles: number;
  }>;
}

export function createRetrievalProjectionSynchronizer(input: {
  readonly dao: RetrievalProjectionDao;
  readonly provider: OpenAIRetrievalGateway;
  readonly config: OpenAIRetrievalConfig;
}): RetrievalProjectionSynchronizer {
  return {
    async syncProjection(syncInput) {
      const attemptedAt = new Date();
      const claim = await input.dao.claim({
        projectionId: syncInput.projectionId,
        attemptedAt,
        claimedBefore: new Date(
          attemptedAt.getTime() - RETRIEVAL_PROJECTION_CLAIM_TIMEOUT_MS,
        ),
        retryFailedBefore: new Date(
          attemptedAt.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
        ),
        maxAttempts: RETRIEVAL_PROJECTION_MAX_ATTEMPTS,
      });
      if (claim.status !== "claimed") return "skipped";

      const work = claim.work;
      let currentOperationId: RetrievalProjectionOperationId | undefined;
      try {
        if (work.desiredState === "absent") {
          await removeProjection(
            input.dao,
            input.provider,
            work,
            syncInput.signal,
          );
          return "absent";
        }

        let providerFileId = work.providerFileId;
        const allFiles = await input.provider.listFiles({
          signal: syncInput.signal,
        });
        if (
          providerFileId !== null &&
          !allFiles.some((file) => file.id === providerFileId)
        ) {
          await input.dao.resetProviderState({
            projectionId: work.projectionId,
            claimId: work.claimId,
            terminal: false,
            errorCode: "provider_file_missing",
          });
          return "indexing";
        }

        if (providerFileId === null) {
          const operation = await input.dao.prepareOperation({
            projectionId: work.projectionId,
            claimId: work.claimId,
            kind: "create_file",
          });
          currentOperationId = operation.id;
          const filename = retrievalProjectionFilename({
            environment: work.environment,
            operationId: operation.id,
          });
          const matching = allFiles
            .filter((file) => file.filename === filename)
            .sort(compareProviderFiles);
          let file = matching[0];
          if (file === undefined) {
            file = await input.provider.createFile({
              filename,
              markdown: work.searchableMarkdown,
              operationId: operation.id,
              signal: syncInput.signal,
            });
          }
          for (const duplicate of matching.slice(1)) {
            await input.provider.deleteFile({
              fileId: duplicate.id,
              signal: syncInput.signal,
            });
          }
          const recorded = await input.dao.recordFileCreated({
            projectionId: work.projectionId,
            claimId: work.claimId,
            operationId: operation.id,
            providerFileId: file.id,
          });
          if (!recorded) throw lostClaim(work.projectionId);
          providerFileId = file.id;
          currentOperationId = undefined;
        }

        let attachment: ProviderVectorStoreFile | undefined;
        if (work.providerVectorStoreFileId !== null) {
          attachment = await input.provider.retrieveVectorStoreFile({
            vectorStoreId: work.vectorStoreId,
            fileId: work.providerVectorStoreFileId,
            signal: syncInput.signal,
          });
        }
        if (attachment === undefined) {
          const operation = await input.dao.prepareOperation({
            projectionId: work.projectionId,
            claimId: work.claimId,
            kind: "attach_file",
            providerFileId,
          });
          currentOperationId = operation.id;
          const attachments = await input.provider.listVectorStoreFiles({
            vectorStoreId: work.vectorStoreId,
            signal: syncInput.signal,
          });
          attachment = attachments.find(
            (candidate) => candidate.id === providerFileId,
          );
          if (
            attachment !== undefined &&
            !expectedAttachmentIdentity(
              work,
              providerFileId,
              attachment,
              work.vectorStoreId,
            )
          ) {
            const detach = await input.dao.prepareOperation({
              projectionId: work.projectionId,
              claimId: work.claimId,
              kind: "detach_file",
              providerFileId,
              providerVectorStoreFileId: attachment.id,
            });
            currentOperationId = detach.id;
            await input.provider.detachFile({
              vectorStoreId: work.vectorStoreId,
              fileId: attachment.id,
              signal: syncInput.signal,
            });
            const recorded = await input.dao.recordRepairDetached({
              projectionId: work.projectionId,
              claimId: work.claimId,
              operationId: detach.id,
              providerFileId,
              providerVectorStoreFileId: attachment.id,
            });
            if (!recorded) throw lostClaim(work.projectionId);
            currentOperationId = undefined;
            attachment = undefined;
          }
          if (attachment === undefined) {
            attachment = await input.provider.attachFile({
              vectorStoreId: work.vectorStoreId,
              fileId: providerFileId,
              attributes: providerAttributes(work, operation),
              operationId: operation.id,
              signal: syncInput.signal,
            });
          }
          const recorded = await input.dao.recordAttached({
            projectionId: work.projectionId,
            claimId: work.claimId,
            operationId: operation.id,
            providerFileId,
            providerVectorStoreFileId: attachment.id,
            ingestionStatus: attachment.status,
          });
          if (!recorded) throw lostClaim(work.projectionId);
          currentOperationId = undefined;
        }

        if (attachment.status === "completed") {
          const recorded = await input.dao.recordReady({
            projectionId: work.projectionId,
            claimId: work.claimId,
            ingestionStatus: "completed",
          });
          if (!recorded) throw lostClaim(work.projectionId);
          return "ready";
        }
        if (attachment.status === "in_progress") {
          const recorded = await input.dao.recordIndexing({
            projectionId: work.projectionId,
            claimId: work.claimId,
            ingestionStatus: "in_progress",
          });
          if (!recorded) throw lostClaim(work.projectionId);
          return "indexing";
        }

        const cleanup = await removeProviderObjects(
          input.dao,
          input.provider,
          {
            ...work,
            providerFileId,
            providerVectorStoreFileId: attachment.id,
          },
          syncInput.signal,
        );
        const terminal =
          attachment.failureCode === "invalid_file" ||
          attachment.failureCode === "unsupported_file";
        const reset = await input.dao.resetProviderState({
          projectionId: work.projectionId,
          claimId: work.claimId,
          ...cleanup,
          terminal,
          errorCode: terminal
            ? "provider_invalid_file"
            : "provider_ingestion_failed",
        });
        if (!reset) throw lostClaim(work.projectionId);
        if (terminal) {
          throw new RetrievalProjectionError({
            classification: "terminal",
            code: "provider_invalid_file",
            message: "OpenAI could not index the deterministic visual profile.",
            projectionId: work.projectionId,
          });
        }
        return "indexing";
      } catch (error: unknown) {
        if (error instanceof OpenAIRetrievalError) {
          await input.dao.recordFailure({
            projectionId: work.projectionId,
            claimId: work.claimId,
            errorCode: error.code,
            terminal: error.classification === "terminal",
            ...(error.classification === "terminal" &&
            currentOperationId !== undefined
              ? { operationId: currentOperationId }
              : {}),
          });
          throw new RetrievalProjectionError({
            classification: error.classification,
            code: error.code,
            message: error.message,
            projectionId: work.projectionId,
          });
        }
        throw error;
      }
    },

    async reconcileProviderDrift(reconcileInput) {
      const inventory = await input.dao.listInventory({
        environment: input.config.environment,
      });
      const vectorStoreIds = new Set<VectorStoreId>([
        input.config.vectorStoreId,
        ...inventory.map((item) => item.vectorStoreId),
      ]);
      const attachmentsByStore = new Map<
        VectorStoreId,
        ProviderVectorStoreFile[]
      >();
      for (const vectorStoreId of vectorStoreIds) {
        try {
          attachmentsByStore.set(
            vectorStoreId,
            await input.provider.listVectorStoreFiles({
              vectorStoreId,
              signal: reconcileInput.signal,
            }),
          );
        } catch (error: unknown) {
          if (
            error instanceof OpenAIRetrievalError &&
            error.code === "provider_not_found" &&
            vectorStoreId !== input.config.vectorStoreId
          ) {
            // A retired store may already have been removed by an operator.
            // Its rows still converge through idempotent cleanup. The active
            // store gets no such concession: rebuilding nowhere must fail.
            attachmentsByStore.set(vectorStoreId, []);
            continue;
          }
          throw error;
        }
      }
      const files = await input.provider.listFiles({
        signal: reconcileInput.signal,
      });
      const filesById = new Map(files.map((file) => [file.id, file]));
      const desiredById = new Map(
        inventory
          .filter((item) => item.desiredState === "present")
          .map((item) => [item.projectionId, item]),
      );
      const desiredFileIds = new Set(
        [...desiredById.values()].flatMap((item) =>
          item.providerFileId === null ? [] : [item.providerFileId],
        ),
      );
      const desiredByAttachment = new Map(
        [...desiredById.values()].flatMap((item) =>
          item.providerVectorStoreFileId === null
            ? []
            : [
                [
                  attachmentKey(
                    item.vectorStoreId,
                    item.providerVectorStoreFileId,
                  ),
                  item,
                ] as const,
              ],
        ),
      );

      let missing = 0;
      for (const projection of desiredById.values()) {
        if (projection.providerFileId === null) continue;
        const fileMissing = !filesById.has(projection.providerFileId);
        const attachment = (
          attachmentsByStore.get(projection.vectorStoreId) ?? []
        ).find(
          (candidate) => candidate.id === projection.providerVectorStoreFileId,
        );
        const identityMatches =
          attachment !== undefined &&
          expectedAttachment(projection, attachment, projection.vectorStoreId);
        const needsRepair =
          fileMissing ||
          !identityMatches ||
          (projection.status === "ready" && attachment.status !== "completed");
        if (!needsRepair) continue;
        if (fileMissing) {
          if (
            await input.dao.beginProviderRepair({
              projectionId: projection.projectionId,
              fileMissing: true,
              expectedProviderFileId: projection.providerFileId,
              expectedProviderVectorStoreFileId:
                projection.providerVectorStoreFileId,
              expectedStateVersion: projection.stateVersion,
            })
          ) {
            missing += 1;
          }
          continue;
        }
        if (
          projection.providerVectorStoreFileId !== null &&
          (await input.dao.beginProviderRepair({
            projectionId: projection.projectionId,
            fileMissing: false,
            expectedProviderFileId: projection.providerFileId,
            expectedProviderVectorStoreFileId:
              projection.providerVectorStoreFileId,
            expectedStateVersion: projection.stateVersion,
          }))
        ) {
          missing += 1;
        }
      }

      const keptAttachmentFileIds = new Set<string>();
      const excessAttachments: Array<{
        readonly vectorStoreId: VectorStoreId;
        readonly attachment: ProviderVectorStoreFile;
      }> = [];
      for (const [vectorStoreId, attachments] of attachmentsByStore) {
        for (const attachment of attachments) {
          const recordedDesired = desiredByAttachment.get(
            attachmentKey(vectorStoreId, attachment.id),
          );
          if (recordedDesired !== undefined) {
            if (
              expectedAttachment(recordedDesired, attachment, vectorStoreId)
            ) {
              keptAttachmentFileIds.add(attachment.id);
              continue;
            }
            if (
              attachmentTargetsProjection(
                recordedDesired,
                attachment,
                vectorStoreId,
              )
            ) {
              // The claimed synchronizer owns replacement of an attachment for
              // the current File. Stateless cleanup must not race reattachment.
              continue;
            }
            excessAttachments.push({ vectorStoreId, attachment });
            continue;
          }
          if (!ownedByEnvironment(attachment, input.config.environment)) {
            continue;
          }
          const projectionId = stringAttribute(
            attachment.attributes,
            RETRIEVAL_ATTRIBUTE_KEYS.projectionId,
          );
          const parsedProjectionId =
            retrievalProjectionIdSchema.safeParse(projectionId);
          const desired = !parsedProjectionId.success
            ? undefined
            : desiredById.get(parsedProjectionId.data);
          if (desired !== undefined) {
            if (expectedAttachment(desired, attachment, vectorStoreId)) {
              keptAttachmentFileIds.add(attachment.id);
              continue;
            }
            if (
              attachmentTargetsProjection(desired, attachment, vectorStoreId)
            ) {
              continue;
            }
          }
          excessAttachments.push({ vectorStoreId, attachment });
        }
      }

      let excess = 0;
      const deletedFiles = new Set<string>();
      for (const { vectorStoreId, attachment } of excessAttachments) {
        await input.provider.detachFile({
          vectorStoreId,
          fileId: attachment.id,
          signal: reconcileInput.signal,
        });
        excess += 1;
        const file = filesById.get(attachment.id);
        if (
          file !== undefined &&
          ownedFile(file, input.config.environment) &&
          !desiredFileIds.has(file.id) &&
          !keptAttachmentFileIds.has(file.id)
        ) {
          await input.provider.deleteFile({
            fileId: file.id,
            signal: reconcileInput.signal,
          });
          deletedFiles.add(file.id);
        }
      }

      const allAttachedIds = new Set(
        [...attachmentsByStore.values()].flatMap((attachments) =>
          attachments.map((attachment) => attachment.id),
        ),
      );
      let orphanFiles = 0;
      for (const file of files) {
        if (
          deletedFiles.has(file.id) ||
          !ownedFile(file, input.config.environment) ||
          desiredFileIds.has(file.id) ||
          allAttachedIds.has(file.id)
        ) {
          continue;
        }
        await input.provider.deleteFile({
          fileId: file.id,
          signal: reconcileInput.signal,
        });
        orphanFiles += 1;
      }
      return { missing, excess, orphanFiles };
    },
  };
}

export async function runRetrievalProjectionReconciliation(input: {
  readonly dao: RetrievalProjectionDao;
  readonly synchronizer: RetrievalProjectionSynchronizer;
  readonly coordinates: RetrievalProjectionCoordinates;
  readonly limit?: number;
}): Promise<{
  readonly created: number;
  readonly markedAbsent: number;
  readonly synchronized: number;
  readonly missing: number;
  readonly excess: number;
  readonly orphanFiles: number;
}> {
  const limit = input.limit ?? RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT;
  const desired = await input.dao.reconcileDesired({
    ...input.coordinates,
    limit,
  });
  const drift = await input.synchronizer.reconcileProviderDrift({
    signal: AbortSignal.timeout(RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS),
  });
  const now = new Date();
  const candidates = await input.dao.listSyncCandidates({
    environment: input.coordinates.environment,
    limit,
    claimedBefore: new Date(
      now.getTime() - RETRIEVAL_PROJECTION_CLAIM_TIMEOUT_MS,
    ),
    retryFailedBefore: new Date(
      now.getTime() - RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS,
    ),
  });
  for (const projectionId of candidates) {
    await input.synchronizer.syncProjection({
      projectionId,
      signal: AbortSignal.timeout(RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS),
    });
  }
  return {
    ...desired,
    synchronized: candidates.length,
    ...drift,
  };
}

async function removeProjection(
  dao: RetrievalProjectionDao,
  provider: OpenAIRetrievalGateway,
  work: RetrievalProjectionWork,
  signal: AbortSignal,
): Promise<void> {
  const cleanup = await removeProviderObjects(dao, provider, work, signal);
  const recorded = await dao.recordAbsent({
    projectionId: work.projectionId,
    claimId: work.claimId,
    ...cleanup,
  });
  if (!recorded) throw lostClaim(work.projectionId);
}

async function removeProviderObjects(
  dao: RetrievalProjectionDao,
  provider: OpenAIRetrievalGateway,
  work: RetrievalProjectionWork,
  signal: AbortSignal,
): Promise<{
  readonly detachOperationId?: RetrievalProjectionOperationId;
  readonly deleteOperationId?: RetrievalProjectionOperationId;
}> {
  let detachOperationId: RetrievalProjectionOperationId | undefined;
  let deleteOperationId: RetrievalProjectionOperationId | undefined;
  if (work.providerVectorStoreFileId !== null) {
    const operation = await dao.prepareOperation({
      projectionId: work.projectionId,
      claimId: work.claimId,
      kind: "detach_file",
      providerFileId: work.providerFileId ?? work.providerVectorStoreFileId,
      providerVectorStoreFileId: work.providerVectorStoreFileId,
    });
    detachOperationId = operation.id;
    await provider.detachFile({
      vectorStoreId: work.vectorStoreId,
      fileId: work.providerVectorStoreFileId,
      signal,
    });
  }
  if (work.providerFileId !== null) {
    const operation = await dao.prepareOperation({
      projectionId: work.projectionId,
      claimId: work.claimId,
      kind: "delete_file",
      providerFileId: work.providerFileId,
    });
    deleteOperationId = operation.id;
    await provider.deleteFile({ fileId: work.providerFileId, signal });
  }
  return {
    ...(detachOperationId === undefined ? {} : { detachOperationId }),
    ...(deleteOperationId === undefined ? {} : { deleteOperationId }),
  };
}

function providerAttributes(
  work: RetrievalProjectionWork,
  operation: RetrievalProjectionOperation,
): ProviderAttributes {
  return {
    [RETRIEVAL_ATTRIBUTE_KEYS.environment]: work.environment,
    [RETRIEVAL_ATTRIBUTE_KEYS.projectionId]: work.projectionId,
    [RETRIEVAL_ATTRIBUTE_KEYS.operationId]: operation.id,
    [RETRIEVAL_ATTRIBUTE_KEYS.assetId]: work.assetId,
    [RETRIEVAL_ATTRIBUTE_KEYS.representationId]: work.representationId,
    [RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum]: work.sourceChecksumSha256,
    [RETRIEVAL_ATTRIBUTE_KEYS.representationVersion]:
      work.representationVersion,
    [RETRIEVAL_ATTRIBUTE_KEYS.purpose]: "library_reference",
    [RETRIEVAL_ATTRIBUTE_KEYS.approvalState]: "approved",
  };
}

function compareProviderFiles(left: ProviderFile, right: ProviderFile): number {
  const created = left.createdAt - right.createdAt;
  return created === 0 ? left.id.localeCompare(right.id) : created;
}

function ownedByEnvironment(
  file: ProviderVectorStoreFile,
  environment: RetrievalEnvironment,
): boolean {
  return (
    stringAttribute(file.attributes, RETRIEVAL_ATTRIBUTE_KEYS.environment) ===
    environment
  );
}

function expectedAttachment(
  projection: RetrievalProjectionInventoryItem,
  attachment: ProviderVectorStoreFile,
  vectorStoreId: VectorStoreId,
): boolean {
  return (
    projection.providerVectorStoreFileId === attachment.id &&
    expectedAttachmentIdentity(
      projection,
      projection.providerFileId,
      attachment,
      vectorStoreId,
    )
  );
}

function expectedAttachmentIdentity(
  projection: Pick<
    RetrievalProjectionInventoryItem,
    | "environment"
    | "vectorStoreId"
    | "projectionId"
    | "assetId"
    | "representationId"
    | "sourceChecksumSha256"
    | "representationVersion"
  >,
  providerFileId: string | null,
  attachment: ProviderVectorStoreFile,
  vectorStoreId: VectorStoreId,
): boolean {
  const attributes = attachment.attributes;
  return (
    projection.vectorStoreId === vectorStoreId &&
    attachment.vectorStoreId === vectorStoreId &&
    providerFileId === attachment.id &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.environment] ===
      projection.environment &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.projectionId] ===
      projection.projectionId &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.assetId] === projection.assetId &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.representationId] ===
      projection.representationId &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum] ===
      projection.sourceChecksumSha256 &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.representationVersion] ===
      projection.representationVersion &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.purpose] === "library_reference" &&
    attributes[RETRIEVAL_ATTRIBUTE_KEYS.approvalState] === "approved"
  );
}

function attachmentTargetsProjection(
  projection: RetrievalProjectionInventoryItem,
  attachment: ProviderVectorStoreFile,
  vectorStoreId: VectorStoreId,
): boolean {
  return (
    projection.vectorStoreId === vectorStoreId &&
    attachment.vectorStoreId === vectorStoreId &&
    projection.providerFileId === attachment.id
  );
}

function attachmentKey(vectorStoreId: VectorStoreId, fileId: string): string {
  return `${vectorStoreId}\u0000${fileId}`;
}

function stringAttribute(
  attributes: ProviderAttributes,
  key: string,
): string | undefined {
  const value = attributes[key];
  return typeof value === "string" ? value : undefined;
}

function ownedFile(
  file: ProviderFile,
  environment: RetrievalEnvironment,
): boolean {
  return (
    parseRetrievalProjectionFilename(file.filename)?.environment === environment
  );
}

function lostClaim(projectionId: string): RetrievalProjectionError {
  return new RetrievalProjectionError({
    classification: "invariant",
    code: "claim_lost",
    message:
      "The retrieval projection claim changed before its result was recorded.",
    projectionId,
  });
}
