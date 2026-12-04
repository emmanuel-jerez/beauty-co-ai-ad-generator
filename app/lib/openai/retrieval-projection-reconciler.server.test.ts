import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vitest";

import { sha256ChecksumSchema } from "~/schemas/asset";
import { imageRepresentationIdSchema } from "~/schemas/image-representation";
import {
  retrievalEnvironmentSchema,
  retrievalProjectionClaimIdSchema,
  retrievalProjectionIdSchema,
  retrievalProjectionOperationIdSchema,
  vectorStoreIdSchema,
} from "~/schemas/retrieval-projection";

import type { OpenAIRetrievalConfig } from "./openai-env.server";
import type {
  OpenAIRetrievalGateway,
  ProviderVectorStoreFile,
} from "./openai-retrieval.types";
import {
  OpenAIRetrievalError,
  RetrievalProjectionError,
} from "./retrieval-projection-errors.server";
import { retrievalProjectionFilename } from "./retrieval-projection-policy";
import {
  createRetrievalProjectionSynchronizer,
  runRetrievalProjectionReconciliation,
  type RetrievalProjectionSynchronizer,
} from "./retrieval-projection-reconciler.server";
import type {
  RetrievalProjectionDao,
  RetrievalProjectionInventoryItem,
  RetrievalProjectionWork,
} from "./retrieval-projection.types";

const ENVIRONMENT = retrievalEnvironmentSchema.parse("test");
const VECTOR_STORE_ID = vectorStoreIdSchema.parse("vs_test_store");
const RETIRED_STORE_ID = vectorStoreIdSchema.parse("vs_retired_store");
const CONFIG: OpenAIRetrievalConfig = {
  apiKey: Redacted.make("sk-test"),
  environment: ENVIRONMENT,
  vectorStoreId: VECTOR_STORE_ID,
};
const PROJECTION_ID = retrievalProjectionIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const REPRESENTATION_ID = imageRepresentationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const CLAIM_ID = retrievalProjectionClaimIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const CREATE_OPERATION_ID = retrievalProjectionOperationIdSchema.parse(
  "44444444-4444-4444-8444-444444444444",
);
const ATTACH_OPERATION_ID = retrievalProjectionOperationIdSchema.parse(
  "55555555-5555-4555-8555-555555555555",
);
const DETACH_OPERATION_ID = retrievalProjectionOperationIdSchema.parse(
  "66666666-6666-4666-8666-666666666666",
);
const DELETE_OPERATION_ID = retrievalProjectionOperationIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const FILE_ID = "file_owned";
const CHECKSUM = sha256ChecksumSchema.parse("a".repeat(64));
const SIGNAL = new AbortController().signal;
const STATE_VERSION = "12345";

const BASE_WORK: RetrievalProjectionWork = {
  projectionId: PROJECTION_ID,
  representationId: REPRESENTATION_ID,
  assetId: "88888888-8888-4888-8888-888888888888",
  sourceChecksumSha256: CHECKSUM,
  representationVersion: "visual-profile-v1",
  searchableMarkdown: "# Derived visual profile",
  environment: ENVIRONMENT,
  vectorStoreId: VECTOR_STORE_ID,
  desiredState: "present",
  status: "creating_file",
  providerFileId: null,
  providerVectorStoreFileId: null,
  providerIngestionStatus: null,
  attemptCount: 1,
  claimId: CLAIM_ID,
};

const READY_INVENTORY: RetrievalProjectionInventoryItem = {
  projectionId: PROJECTION_ID,
  representationId: REPRESENTATION_ID,
  assetId: BASE_WORK.assetId,
  sourceChecksumSha256: CHECKSUM,
  representationVersion: BASE_WORK.representationVersion,
  environment: ENVIRONMENT,
  vectorStoreId: VECTOR_STORE_ID,
  desiredState: "present",
  status: "ready",
  providerFileId: FILE_ID,
  providerVectorStoreFileId: FILE_ID,
  stateVersion: STATE_VERSION,
};

const EXPECTED_ATTRIBUTES = {
  beauty_co_environment: ENVIRONMENT,
  beauty_co_projection_id: PROJECTION_ID,
  asset_id: BASE_WORK.assetId,
  representation_id: REPRESENTATION_ID,
  source_checksum: CHECKSUM,
  representation_version: BASE_WORK.representationVersion,
  purpose: "library_reference",
  approval_state: "approved",
} as const;

function dao(
  work: RetrievalProjectionWork = BASE_WORK,
): RetrievalProjectionDao {
  return {
    reconcileDesired: vi.fn(async () => ({ created: 0, markedAbsent: 0 })),
    requestAssetAbsent: vi.fn(async () => []),
    listSyncCandidates: vi.fn(async () => []),
    claim: vi.fn(async () => ({ status: "claimed" as const, work })),
    prepareOperation: vi.fn(async (input) => ({
      id:
        input.kind === "create_file"
          ? CREATE_OPERATION_ID
          : input.kind === "attach_file"
            ? ATTACH_OPERATION_ID
            : input.kind === "detach_file"
              ? DETACH_OPERATION_ID
              : DELETE_OPERATION_ID,
      kind: input.kind,
      providerFileId: input.providerFileId ?? null,
      providerVectorStoreFileId: input.providerVectorStoreFileId ?? null,
    })),
    recordFileCreated: vi.fn(async () => true),
    recordAttached: vi.fn(async () => true),
    recordRepairDetached: vi.fn(async () => true),
    recordReady: vi.fn(async () => true),
    recordIndexing: vi.fn(async () => true),
    recordAbsent: vi.fn(async () => true),
    resetProviderState: vi.fn(async () => true),
    recordFailure: vi.fn(async () => undefined),
    listInventory: vi.fn(async () => []),
    beginProviderRepair: vi.fn(async () => true),
  };
}

function attachment(
  status: ProviderVectorStoreFile["status"] = "completed",
  failureCode: ProviderVectorStoreFile["failureCode"] = null,
): ProviderVectorStoreFile {
  return {
    id: FILE_ID,
    vectorStoreId: VECTOR_STORE_ID,
    status,
    failureCode,
    attributes: { beauty_co_environment: ENVIRONMENT },
  };
}

function provider(): OpenAIRetrievalGateway {
  return {
    listFiles: vi.fn(async () => []),
    listVectorStoreFiles: vi.fn(async () => []),
    createFile: vi.fn(async (input) => ({
      id: FILE_ID,
      filename: input.filename,
      purpose: "user_data",
      createdAt: 1,
    })),
    attachFile: vi.fn(async () => attachment()),
    retrieveVectorStoreFile: vi.fn(async () => undefined),
    detachFile: vi.fn(async () => undefined),
    deleteFile: vi.fn(async () => undefined),
    search: vi.fn(async () => []),
  };
}

function synchronizer(): RetrievalProjectionSynchronizer {
  return {
    syncProjection: vi.fn(),
    reconcileProviderDrift: vi.fn(),
  };
}

describe("retrieval projection reconciliation", () => {
  it.each(["busy", "settled", "failed", "not-found"] as const)(
    "skips provider work when the claim is %s",
    async (status) => {
      const projections = dao();
      vi.mocked(projections.claim).mockResolvedValue({ status });
      const openai = provider();

      await expect(
        createRetrievalProjectionSynchronizer({
          dao: projections,
          provider: openai,
          config: CONFIG,
        }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
      ).resolves.toBe("skipped");
      expect(openai.listFiles).not.toHaveBeenCalled();
    },
  );

  it("creates and attaches a missing projection with truthful attributes", async () => {
    const projections = dao();
    const openai = provider();

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("ready");
    expect(openai.createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: retrievalProjectionFilename({
          environment: ENVIRONMENT,
          operationId: CREATE_OPERATION_ID,
        }),
        markdown: BASE_WORK.searchableMarkdown,
        operationId: CREATE_OPERATION_ID,
      }),
    );
    expect(openai.attachFile).toHaveBeenCalledWith(
      expect.objectContaining({
        vectorStoreId: VECTOR_STORE_ID,
        fileId: FILE_ID,
        operationId: ATTACH_OPERATION_ID,
        attributes: expect.objectContaining({
          beauty_co_environment: ENVIRONMENT,
          beauty_co_projection_id: PROJECTION_ID,
          asset_id: BASE_WORK.assetId,
          approval_state: "approved",
          purpose: "library_reference",
        }),
      }),
    );
  });

  it("keeps the oldest ambiguous File and deletes later duplicates", async () => {
    const projections = dao();
    const openai = provider();
    const filename = retrievalProjectionFilename({
      environment: ENVIRONMENT,
      operationId: CREATE_OPERATION_ID,
    });
    vi.mocked(openai.listFiles).mockResolvedValue([
      { id: "file_later", filename, purpose: "user_data", createdAt: 2 },
      { id: "file_earlier", filename, purpose: "user_data", createdAt: 1 },
      {
        id: "file_other",
        filename: "other.md",
        purpose: "user_data",
        createdAt: 0,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      { ...attachment(), id: "file_earlier" },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("ready");
    expect(openai.createFile).not.toHaveBeenCalled();
    expect(openai.deleteFile).toHaveBeenCalledWith({
      fileId: "file_later",
      signal: SIGNAL,
    });
    expect(projections.recordFileCreated).toHaveBeenCalledWith(
      expect.objectContaining({ providerFileId: "file_earlier" }),
    );
  });

  it("resets app state when a recorded provider File disappeared", async () => {
    const projections = dao({
      ...BASE_WORK,
      status: "indexing",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
      providerIngestionStatus: "in_progress",
    });
    const openai = provider();

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("indexing");
    expect(projections.resetProviderState).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      claimId: CLAIM_ID,
      terminal: false,
      errorCode: "provider_file_missing",
    });
    expect(openai.retrieveVectorStoreFile).not.toHaveBeenCalled();
  });

  it("adopts a File created before a crashed response and avoids a duplicate", async () => {
    const projections = dao();
    const openai = provider();
    const filename = retrievalProjectionFilename({
      environment: ENVIRONMENT,
      operationId: CREATE_OPERATION_ID,
    });
    vi.mocked(openai.listFiles).mockResolvedValue([
      { id: FILE_ID, filename, purpose: "user_data", createdAt: 1 },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      { ...attachment(), attributes: EXPECTED_ATTRIBUTES },
    ]);
    const synchronizer = createRetrievalProjectionSynchronizer({
      dao: projections,
      provider: openai,
      config: CONFIG,
    });

    await expect(
      synchronizer.syncProjection({
        projectionId: PROJECTION_ID,
        signal: SIGNAL,
      }),
    ).resolves.toBe("ready");
    expect(openai.createFile).not.toHaveBeenCalled();
    expect(openai.attachFile).not.toHaveBeenCalled();
    expect(projections.recordFileCreated).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      claimId: CLAIM_ID,
      operationId: CREATE_OPERATION_ID,
      providerFileId: FILE_ID,
    });
    expect(projections.recordReady).toHaveBeenCalledOnce();
  });

  it("replaces drifted attachment identity inside the claimed durable operation", async () => {
    const projections = dao({
      ...BASE_WORK,
      status: "attaching",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: null,
    });
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: FILE_ID,
        filename: "owned.md",
        purpose: "user_data",
        createdAt: 1,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      {
        ...attachment(),
        attributes: {
          ...EXPECTED_ATTRIBUTES,
          asset_id: "99999999-9999-4999-8999-999999999999",
        },
      },
    ]);
    vi.mocked(openai.attachFile).mockResolvedValue({
      ...attachment(),
      attributes: EXPECTED_ATTRIBUTES,
    });

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("ready");
    expect(projections.recordRepairDetached).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      claimId: CLAIM_ID,
      operationId: DETACH_OPERATION_ID,
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
    });
    const prepare = vi.mocked(projections.prepareOperation);
    const detach = vi.mocked(openai.detachFile);
    const recordDetach = vi.mocked(projections.recordRepairDetached);
    const attach = vi.mocked(openai.attachFile);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "detach_file" }),
    );
    expect(prepare.mock.invocationCallOrder[1]).toBeLessThan(
      detach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(detach.mock.invocationCallOrder[0]).toBeLessThan(
      recordDetach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(recordDetach.mock.invocationCallOrder[0]).toBeLessThan(
      attach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("persists detach and delete operations before provider cleanup", async () => {
    const projections = dao({
      ...BASE_WORK,
      desiredState: "absent",
      status: "removing",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
      providerIngestionStatus: "completed",
    });
    const openai = provider();
    const synchronizer = createRetrievalProjectionSynchronizer({
      dao: projections,
      provider: openai,
      config: CONFIG,
    });

    await expect(
      synchronizer.syncProjection({
        projectionId: PROJECTION_ID,
        signal: SIGNAL,
      }),
    ).resolves.toBe("absent");
    const prepare = vi.mocked(projections.prepareOperation);
    const detach = vi.mocked(openai.detachFile);
    const remove = vi.mocked(openai.deleteFile);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "detach_file" }),
    );
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "delete_file" }),
    );
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      detach.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(prepare.mock.invocationCallOrder[1]).toBeLessThan(
      remove.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    expect(projections.recordAbsent).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      claimId: CLAIM_ID,
      detachOperationId: DETACH_OPERATION_ID,
      deleteOperationId: DELETE_OPERATION_ID,
    });
  });

  it("releases an in-progress attachment for a later polling pass", async () => {
    const projections = dao({
      ...BASE_WORK,
      status: "indexing",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
      providerIngestionStatus: "in_progress",
    });
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      { id: FILE_ID, filename: "owned.md", purpose: "user_data", createdAt: 1 },
    ]);
    vi.mocked(openai.retrieveVectorStoreFile).mockResolvedValue(
      attachment("in_progress"),
    );

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("indexing");
    expect(projections.recordIndexing).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      claimId: CLAIM_ID,
      ingestionStatus: "in_progress",
    });
    expect(projections.recordReady).not.toHaveBeenCalled();
  });

  it("cleans up and terminally classifies an invalid provider document", async () => {
    const projections = dao({
      ...BASE_WORK,
      status: "indexing",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
      providerIngestionStatus: "in_progress",
    });
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      { id: FILE_ID, filename: "owned.md", purpose: "user_data", createdAt: 1 },
    ]);
    vi.mocked(openai.retrieveVectorStoreFile).mockResolvedValue(
      attachment("failed", "invalid_file"),
    );

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).rejects.toMatchObject({
      _tag: "RetrievalProjectionError",
      classification: "terminal",
      code: "provider_invalid_file",
    } satisfies Partial<RetrievalProjectionError>);
    expect(openai.detachFile).toHaveBeenCalledOnce();
    expect(openai.deleteFile).toHaveBeenCalledOnce();
    expect(projections.resetProviderState).toHaveBeenCalledWith(
      expect.objectContaining({
        terminal: true,
        errorCode: "provider_invalid_file",
      }),
    );
  });

  it("cleans up a retryable provider indexing failure for a fresh File", async () => {
    const projections = dao({
      ...BASE_WORK,
      status: "indexing",
      providerFileId: FILE_ID,
      providerVectorStoreFileId: FILE_ID,
      providerIngestionStatus: "in_progress",
    });
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      { id: FILE_ID, filename: "owned.md", purpose: "user_data", createdAt: 1 },
    ]);
    vi.mocked(openai.retrieveVectorStoreFile).mockResolvedValue(
      attachment("failed", "server_error"),
    );

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).resolves.toBe("indexing");
    expect(projections.resetProviderState).toHaveBeenCalledWith(
      expect.objectContaining({
        terminal: false,
        errorCode: "provider_ingestion_failed",
      }),
    );
  });

  it.each([
    ["transient", false, undefined],
    ["terminal", true, CREATE_OPERATION_ID],
  ] as const)(
    "records a %s provider failure without provider detail",
    async (classification, terminal, operationId) => {
      const projections = dao();
      const openai = provider();
      const error = new OpenAIRetrievalError({
        classification,
        code:
          classification === "terminal" ? "provider_request" : "rate_limited",
        message: "OpenAI could not complete projection.",
      });
      if (classification === "terminal") {
        vi.mocked(openai.createFile).mockRejectedValue(error);
      } else {
        vi.mocked(openai.listFiles).mockRejectedValue(error);
      }

      await expect(
        createRetrievalProjectionSynchronizer({
          dao: projections,
          provider: openai,
          config: CONFIG,
        }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
      ).rejects.toMatchObject({
        _tag: "RetrievalProjectionError",
        classification,
        code: error.code,
      });
      expect(projections.recordFailure).toHaveBeenCalledWith({
        projectionId: PROJECTION_ID,
        claimId: CLAIM_ID,
        errorCode: error.code,
        terminal,
        ...(operationId === undefined ? {} : { operationId }),
      });
    },
  );

  it("surfaces a lost persistence claim as an invariant", async () => {
    const projections = dao();
    vi.mocked(projections.recordFileCreated).mockResolvedValue(false);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: provider(),
        config: CONFIG,
      }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
    ).rejects.toMatchObject({
      _tag: "RetrievalProjectionError",
      classification: "invariant",
      code: "claim_lost",
    });
  });

  it.each([
    ["attachment", "recordAttached", "completed"],
    ["ready state", "recordReady", "completed"],
    ["indexing state", "recordIndexing", "in_progress"],
    ["provider reset", "resetProviderState", "failed"],
  ] as const)(
    "surfaces a claim lost while persisting %s",
    async (_label, persistenceMethod, providerStatus) => {
      const projections = dao();
      vi.mocked(projections[persistenceMethod]).mockResolvedValue(false);
      const openai = provider();
      vi.mocked(openai.attachFile).mockResolvedValue(
        attachment(
          providerStatus,
          providerStatus === "failed" ? "server_error" : null,
        ),
      );

      await expect(
        createRetrievalProjectionSynchronizer({
          dao: projections,
          provider: openai,
          config: CONFIG,
        }).syncProjection({ projectionId: PROJECTION_ID, signal: SIGNAL }),
      ).rejects.toMatchObject({
        _tag: "RetrievalProjectionError",
        classification: "invariant",
        code: "claim_lost",
      });
    },
  );

  it("repairs missing desired state and removes only environment-owned excess", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([
      {
        ...READY_INVENTORY,
        providerFileId: "file_missing",
        providerVectorStoreFileId: "file_missing",
      },
    ]);
    const openai = provider();
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      {
        id: "file_excess",
        vectorStoreId: VECTOR_STORE_ID,
        status: "completed",
        failureCode: null,
        attributes: {
          beauty_co_environment: ENVIRONMENT,
          beauty_co_projection_id: "99999999-9999-4999-8999-999999999999",
        },
      },
      {
        id: "file_foreign",
        vectorStoreId: VECTOR_STORE_ID,
        status: "completed",
        failureCode: null,
        attributes: { beauty_co_environment: "production" },
      },
    ]);
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: "file_excess",
        filename: `beauty-co-library-${ENVIRONMENT}-${DELETE_OPERATION_ID}.md`,
        purpose: "user_data",
        createdAt: 1,
      },
      {
        id: "file_orphan",
        filename: `beauty-co-library-${ENVIRONMENT}-${DETACH_OPERATION_ID}.md`,
        purpose: "user_data",
        createdAt: 2,
      },
      {
        id: "file_foreign",
        filename: "someone-else.md",
        purpose: "user_data",
        createdAt: 3,
      },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 1, excess: 1, orphanFiles: 1 });
    expect(projections.beginProviderRepair).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      fileMissing: true,
      expectedProviderFileId: "file_missing",
      expectedProviderVectorStoreFileId: "file_missing",
      expectedStateVersion: STATE_VERSION,
    });
    expect(openai.detachFile).toHaveBeenCalledWith({
      vectorStoreId: VECTOR_STORE_ID,
      fileId: "file_excess",
      signal: SIGNAL,
    });
    expect(openai.deleteFile).toHaveBeenCalledWith({
      fileId: "file_excess",
      signal: SIGNAL,
    });
    expect(openai.deleteFile).toHaveBeenCalledWith({
      fileId: "file_orphan",
      signal: SIGNAL,
    });
    expect(openai.detachFile).not.toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "file_foreign" }),
    );
  });

  it("lets persisted cleanup converge after an operator removed a retired store", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([
      {
        ...READY_INVENTORY,
        vectorStoreId: RETIRED_STORE_ID,
        desiredState: "absent",
        status: "removing",
      },
    ]);
    const openai = provider();
    vi.mocked(openai.listVectorStoreFiles).mockImplementation(
      async ({ vectorStoreId }) => {
        if (vectorStoreId === RETIRED_STORE_ID) {
          throw new OpenAIRetrievalError({
            classification: "terminal",
            code: "provider_not_found",
            message: "The retired store is already absent.",
          });
        }
        return [];
      },
    );

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 0, excess: 0, orphanFiles: 0 });
  });

  it("does not hide a missing active vector store", async () => {
    const openai = provider();
    const missing = new OpenAIRetrievalError({
      classification: "terminal",
      code: "provider_not_found",
      message: "The configured store is absent.",
    });
    vi.mocked(openai.listVectorStoreFiles).mockRejectedValue(missing);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: dao(),
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).rejects.toBe(missing);
  });

  it("does not reopen an attachment-repair episode after its transition", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([
      {
        ...READY_INVENTORY,
        status: "pending",
        providerVectorStoreFileId: null,
      },
    ]);
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: FILE_ID,
        filename: `beauty-co-library-${ENVIRONMENT}-${CREATE_OPERATION_ID}.md`,
        purpose: "user_data",
        createdAt: 1,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      { ...attachment(), attributes: EXPECTED_ATTRIBUTES },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 0, excess: 0, orphanFiles: 0 });
    expect(projections.beginProviderRepair).not.toHaveBeenCalled();
  });

  it("does not count a stale provider observation when its CAS transition loses", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([READY_INVENTORY]);
    vi.mocked(projections.beginProviderRepair).mockResolvedValue(false);
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: FILE_ID,
        filename: `beauty-co-library-${ENVIRONMENT}-${CREATE_OPERATION_ID}.md`,
        purpose: "user_data",
        createdAt: 1,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      {
        ...attachment(),
        attributes: { ...EXPECTED_ATTRIBUTES, purpose: "wrong-purpose" },
      },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 0, excess: 0, orphanFiles: 0 });
    expect(projections.beginProviderRepair).toHaveBeenCalledOnce();
    expect(openai.detachFile).not.toHaveBeenCalled();
    expect(openai.deleteFile).not.toHaveBeenCalled();
  });

  it("keeps a complete desired attachment and its owned File", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([READY_INVENTORY]);
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: FILE_ID,
        filename: `beauty-co-library-${ENVIRONMENT}-${CREATE_OPERATION_ID}.md`,
        purpose: "user_data",
        createdAt: 1,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      {
        ...attachment(),
        attributes: EXPECTED_ATTRIBUTES,
      },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 0, excess: 0, orphanFiles: 0 });
    expect(projections.beginProviderRepair).not.toHaveBeenCalled();
    expect(openai.detachFile).not.toHaveBeenCalled();
    expect(openai.deleteFile).not.toHaveBeenCalled();
  });

  it.each([
    ["environment", "beauty_co_environment", "other"],
    [
      "projection ID",
      "beauty_co_projection_id",
      "99999999-9999-4999-8999-999999999999",
    ],
    ["asset ID", "asset_id", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    [
      "representation ID",
      "representation_id",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ],
    ["source checksum", "source_checksum", "b".repeat(64)],
    ["representation version", "representation_version", "wrong-version"],
    ["purpose", "purpose", "other-purpose"],
    ["approval state", "approval_state", "rejected"],
  ] as const)(
    "transitions a desired attachment with drifted %s for claimed replacement",
    async (_label, attribute, driftedValue) => {
      const projections = dao();
      vi.mocked(projections.listInventory).mockResolvedValue([READY_INVENTORY]);
      const openai = provider();
      vi.mocked(openai.listFiles).mockResolvedValue([
        {
          id: FILE_ID,
          filename: retrievalProjectionFilename({
            environment: ENVIRONMENT,
            operationId: CREATE_OPERATION_ID,
          }),
          purpose: "user_data",
          createdAt: 1,
        },
      ]);
      vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
        {
          ...attachment(),
          attributes: { ...EXPECTED_ATTRIBUTES, [attribute]: driftedValue },
        },
      ]);

      await expect(
        createRetrievalProjectionSynchronizer({
          dao: projections,
          provider: openai,
          config: CONFIG,
        }).reconcileProviderDrift({ signal: SIGNAL }),
      ).resolves.toEqual({ missing: 1, excess: 0, orphanFiles: 0 });
      expect(projections.beginProviderRepair).toHaveBeenCalledWith({
        projectionId: PROJECTION_ID,
        fileMissing: false,
        expectedProviderFileId: FILE_ID,
        expectedProviderVectorStoreFileId: FILE_ID,
        expectedStateVersion: STATE_VERSION,
      });
      expect(openai.detachFile).not.toHaveBeenCalled();
      expect(openai.deleteFile).not.toHaveBeenCalled();
    },
  );

  it("removes a recorded attachment that cannot target the current desired File", async () => {
    const projections = dao();
    vi.mocked(projections.listInventory).mockResolvedValue([
      {
        ...READY_INVENTORY,
        providerFileId: "file_current",
      },
    ]);
    const openai = provider();
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: "file_current",
        filename: retrievalProjectionFilename({
          environment: ENVIRONMENT,
          operationId: CREATE_OPERATION_ID,
        }),
        purpose: "user_data",
        createdAt: 1,
      },
    ]);
    vi.mocked(openai.listVectorStoreFiles).mockResolvedValue([
      { ...attachment(), attributes: EXPECTED_ATTRIBUTES },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: projections,
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 1, excess: 1, orphanFiles: 0 });
    expect(openai.detachFile).toHaveBeenCalledWith({
      vectorStoreId: VECTOR_STORE_ID,
      fileId: FILE_ID,
      signal: SIGNAL,
    });
    expect(openai.deleteFile).not.toHaveBeenCalled();
  });

  it("does not delete a File owned by an overlapping environment name", async () => {
    const openai = provider();
    const overlappingEnvironment = retrievalEnvironmentSchema.parse(
      `${ENVIRONMENT}-mr-63`,
    );
    vi.mocked(openai.listFiles).mockResolvedValue([
      {
        id: "file_other_environment",
        filename: retrievalProjectionFilename({
          environment: overlappingEnvironment,
          operationId: CREATE_OPERATION_ID,
        }),
        purpose: "user_data",
        createdAt: 1,
      },
    ]);

    await expect(
      createRetrievalProjectionSynchronizer({
        dao: dao(),
        provider: openai,
        config: CONFIG,
      }).reconcileProviderDrift({ signal: SIGNAL }),
    ).resolves.toEqual({ missing: 0, excess: 0, orphanFiles: 0 });
    expect(openai.deleteFile).not.toHaveBeenCalled();
  });

  it("runs desired, drift, and bounded candidates as one reconciliation pass", async () => {
    const projections = dao();
    vi.mocked(projections.reconcileDesired).mockResolvedValue({
      created: 1,
      markedAbsent: 2,
    });
    vi.mocked(projections.listSyncCandidates).mockResolvedValue([
      PROJECTION_ID,
    ]);
    const projectionSynchronizer = synchronizer();
    vi.mocked(projectionSynchronizer.reconcileProviderDrift).mockResolvedValue({
      missing: 3,
      excess: 4,
      orphanFiles: 5,
    });
    vi.mocked(projectionSynchronizer.syncProjection).mockResolvedValue("ready");

    await expect(
      runRetrievalProjectionReconciliation({
        dao: projections,
        synchronizer: projectionSynchronizer,
        coordinates: {
          environment: ENVIRONMENT,
          vectorStoreId: VECTOR_STORE_ID,
        },
        limit: 7,
      }),
    ).resolves.toEqual({
      created: 1,
      markedAbsent: 2,
      synchronized: 1,
      missing: 3,
      excess: 4,
      orphanFiles: 5,
    });
    expect(projections.reconcileDesired).toHaveBeenCalledWith({
      environment: ENVIRONMENT,
      vectorStoreId: VECTOR_STORE_ID,
      limit: 7,
    });
    expect(projections.listSyncCandidates).toHaveBeenCalledWith({
      environment: ENVIRONMENT,
      limit: 7,
      claimedBefore: expect.any(Date),
      retryFailedBefore: expect.any(Date),
    });
    expect(projectionSynchronizer.syncProjection).toHaveBeenCalledWith({
      projectionId: PROJECTION_ID,
      signal: expect.any(AbortSignal),
    });
  });
});
