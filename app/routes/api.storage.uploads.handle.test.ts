import type { HandleUploadPresignedOptions } from "@vercel/blob/client";
import type {
  HeadBlobResult,
  IssuedSignedToken,
  PutBlobResult,
} from "@vercel/blob";
import * as Redacted from "effect/Redacted";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { BlobUploadIntent } from "~/lib/db/db.types";
import type {
  BlobGateway,
  BlobUploadIntentDao,
} from "~/lib/storage/storage.types";
import type { HandleUploadPresignedBody } from "@vercel/blob/client";
import {
  blobUploadIntentIdSchema,
  quarantinePathnameSchema,
} from "~/schemas/storage";

const mocks = vi.hoisted(() => ({ handleUploadPresigned: vi.fn() }));

vi.mock("@vercel/blob/client", () => ({
  handleUploadPresigned: mocks.handleUploadPresigned,
}));

const { handleBlobUpload } =
  await import("./api.storage.uploads.handle.server");
type HandleBlobUploadDeps =
  import("./api.storage.uploads.handle.server").HandleBlobUploadDeps;

const NOW = new Date("2026-08-20T12:00:00.000Z");
const INTENT_ID = blobUploadIntentIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const PATHNAME = quarantinePathnameSchema.parse(
  "quarantine/11111111-1111-4111-8111-111111111111/original.png",
);
const AUTH: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};

let captured: HandleUploadPresignedOptions | undefined;

function intent(): BlobUploadIntent {
  return {
    id: INTENT_ID,
    actorUserId: AUTH.userId,
    assetId: null,
    pathname: PATHNAME,
    contentType: "image/png",
    maximumSizeInBytes: 1024,
    expiresAt: new Date("2026-08-20T12:15:00.000Z"),
    authorizedAt: null,
    uploadedAt: null,
    blobSize: null,
    etag: null,
    expirationClaimId: null,
    expirationClaimedAt: null,
    expiredAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function token(): IssuedSignedToken {
  return {
    delegationToken: "delegation",
    clientSigningToken: "signing",
    validUntil: intent().expiresAt.getTime(),
  };
}

function storedBlob(): HeadBlobResult {
  return {
    url: "https://store.private.blob.vercel-storage.com/object",
    downloadUrl:
      "https://store.private.blob.vercel-storage.com/object?download=1",
    pathname: PATHNAME,
    size: 512,
    uploadedAt: NOW,
    contentType: "image/png",
    contentDisposition: "inline",
    cacheControl: "public, max-age=60",
    etag: "etag-example",
  };
}

function dao(): BlobUploadIntentDao {
  return {
    create: vi.fn(),
    findSignable: vi.fn(() => Promise.resolve(intent())),
    markAuthorized: vi.fn(() => Promise.resolve(true)),
    completeUpload: vi.fn((): Promise<"recorded"> =>
      Promise.resolve("recorded"),
    ),
    reconcileClaimedUpload: vi.fn(),
    claimExpired: vi.fn(),
    completeExpiration: vi.fn(),
    releaseExpiration: vi.fn(),
  };
}

function blob(): BlobGateway {
  return {
    issueUploadToken: vi.fn(() => Promise.resolve(token())),
    createReadGrant: vi.fn(),
    head: vi.fn(() => Promise.resolve(storedBlob())),
    headIfExists: vi.fn(),
    delete: vi.fn(),
    readBytes: vi.fn(),
    writeBytes: vi.fn(),
  };
}

function body(
  type: HandleUploadPresignedBody["type"],
): HandleUploadPresignedBody {
  if (type === "blob.generate-presigned-url") {
    return {
      type,
      payload: {
        pathname: PATHNAME,
        multipart: false,
        clientPayload: INTENT_ID,
      },
    };
  }
  const callbackBlob: PutBlobResult = {
    url: storedBlob().url,
    downloadUrl: storedBlob().downloadUrl,
    pathname: PATHNAME,
    contentType: "image/png",
    contentDisposition: "inline",
    etag: "etag-example",
  };
  return {
    type,
    payload: { blob: callbackBlob, tokenPayload: INTENT_ID },
  };
}

function deps(
  event: HandleUploadPresignedBody,
  uploadDao: BlobUploadIntentDao,
  gateway: BlobGateway,
  scheduleProcessing: () => void = vi.fn(),
): HandleBlobUploadDeps {
  return {
    auth: event.type === "blob.generate-presigned-url" ? AUTH : null,
    body: event,
    dao: uploadDao,
    blob: gateway,
    policy: {
      allowedContentTypes: ["image/png"],
      maximumUploadSizeInBytes: 1024,
      quarantineTtlMs: 24 * 60 * 60 * 1_000,
    },
    webhookPublicKey: Redacted.make("public-key"),
    now: NOW,
    scheduleProcessing,
  };
}

function capturedOptions(): HandleUploadPresignedOptions {
  if (captured === undefined) {
    throw new Error("expected handleUploadPresigned options");
  }
  return captured;
}

beforeEach(() => {
  captured = undefined;
  vi.clearAllMocks();
  mocks.handleUploadPresigned.mockImplementation(
    (options: HandleUploadPresignedOptions) => {
      captured = options;
      return Promise.resolve({
        type: "blob.generate-presigned-url",
        presignedUrlPayload: {
          delegationToken: "delegation",
          signature: "signature",
          params: {},
        },
      });
    },
  );
});

describe("presigned Blob upload handler", () => {
  it("binds a grant to the persisted owner and exact pathname", async () => {
    const event = body("blob.generate-presigned-url");
    const uploadDao = dao();
    const gateway = blob();

    const response = await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, gateway),
    );
    const result = await capturedOptions().getSignedToken(
      PATHNAME,
      INTENT_ID,
      false,
    );

    expect(uploadDao.findSignable).toHaveBeenCalledWith({
      id: INTENT_ID,
      actorUserId: AUTH.userId,
      pathname: PATHNAME,
      now: NOW,
    });
    expect(gateway.issueUploadToken).toHaveBeenCalledWith({
      pathname: PATHNAME,
      contentType: "image/png",
      maximumSizeInBytes: 1024,
      validUntil: intent().expiresAt.getTime(),
    });
    expect(result.urlOptions).toMatchObject({
      allowOverwrite: false,
      addRandomSuffix: false,
      allowedContentTypes: ["image/png"],
      maximumSizeInBytes: 1024,
      tokenPayload: INTENT_ID,
    });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("requires a verified session before looking up an upload intent", async () => {
    const event = body("blob.generate-presigned-url");
    const uploadDao = dao();

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      { ...deps(event, uploadDao, blob()), auth: null },
    );

    await expect(
      capturedOptions().getSignedToken(PATHNAME, INTENT_ID, false),
    ).rejects.toThrow(/verified session/u);
    expect(uploadDao.findSignable).not.toHaveBeenCalled();
  });

  it("requires a valid persisted intent identifier", async () => {
    const event = body("blob.generate-presigned-url");
    const uploadDao = dao();

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, blob()),
    );

    await expect(
      capturedOptions().getSignedToken(PATHNAME, "client-payload", false),
    ).rejects.toThrow(/valid server-created intent/u);
    expect(uploadDao.findSignable).not.toHaveBeenCalled();
  });

  it("refuses a pathname with no matching server-created intent", async () => {
    const event = body("blob.generate-presigned-url");
    const uploadDao = dao();
    vi.mocked(uploadDao.findSignable).mockResolvedValue(null);

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, blob()),
    );

    await expect(
      capturedOptions().getSignedToken(
        "quarantine/client/chosen.svg",
        INTENT_ID,
        false,
      ),
    ).rejects.toThrow(/server-created intent/u);
  });

  it("does not return an issued token when expiry wins the authorization race", async () => {
    const event = body("blob.generate-presigned-url");
    const uploadDao = dao();
    const gateway = blob();
    vi.mocked(uploadDao.markAuthorized).mockResolvedValue(false);

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, gateway),
    );

    await expect(
      capturedOptions().getSignedToken(PATHNAME, INTENT_ID, false),
    ).rejects.toThrow(/expired while authorization/u);
    expect(gateway.issueUploadToken).toHaveBeenCalledOnce();
  });

  it("verifies callback metadata against the private object before recording", async () => {
    const event = body("blob.upload-completed");
    const uploadDao = dao();
    const gateway = blob();
    const scheduleProcessing = vi.fn();

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, gateway, scheduleProcessing),
    );
    const callback = capturedOptions().onUploadCompleted;
    if (callback === undefined) throw new Error("expected completion callback");
    if (event.type !== "blob.upload-completed") {
      throw new Error("expected an upload-completed event");
    }
    await callback(event.payload);

    expect(gateway.head).toHaveBeenCalledWith(PATHNAME);
    expect(uploadDao.completeUpload).toHaveBeenCalledWith({
      id: INTENT_ID,
      pathname: PATHNAME,
      blob: storedBlob(),
      now: NOW,
      quarantineExpiresAt: new Date("2026-08-21T12:00:00.000Z"),
    });
    expect(scheduleProcessing).toHaveBeenCalledOnce();
    expect(
      vi.mocked(uploadDao.completeUpload).mock.invocationCallOrder[0],
    ).toBeLessThan(scheduleProcessing.mock.invocationCallOrder[0] ?? 0);
  });

  it("refuses a callback that disagrees with the private object", async () => {
    const event = body("blob.upload-completed");
    const uploadDao = dao();
    const gateway = blob();
    const scheduleProcessing = vi.fn();
    vi.mocked(gateway.head).mockResolvedValue({
      ...storedBlob(),
      etag: "different-etag",
    });

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, gateway, scheduleProcessing),
    );
    const callback = capturedOptions().onUploadCompleted;
    if (callback === undefined || event.type !== "blob.upload-completed") {
      throw new Error("expected an upload-completed callback");
    }

    await expect(callback(event.payload)).rejects.toThrow(
      /does not match the stored private object/u,
    );
    expect(uploadDao.completeUpload).not.toHaveBeenCalled();
    expect(scheduleProcessing).not.toHaveBeenCalled();
  });

  it("does not schedule processing when upload completion did not commit", async () => {
    const event = body("blob.upload-completed");
    const uploadDao = dao();
    const scheduleProcessing = vi.fn();
    vi.mocked(uploadDao.completeUpload).mockRejectedValue(
      new Error("database unavailable"),
    );

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, blob(), scheduleProcessing),
    );
    const callback = capturedOptions().onUploadCompleted;
    if (callback === undefined || event.type !== "blob.upload-completed") {
      throw new Error("expected an upload-completed callback");
    }

    await expect(callback(event.payload)).rejects.toThrow(
      /database unavailable/u,
    );
    expect(scheduleProcessing).not.toHaveBeenCalled();
  });

  it("nudges processing again for an idempotent callback replay", async () => {
    const event = body("blob.upload-completed");
    const uploadDao = dao();
    const scheduleProcessing = vi.fn();
    vi.mocked(uploadDao.completeUpload).mockResolvedValue("duplicate");

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, blob(), scheduleProcessing),
    );
    const callback = capturedOptions().onUploadCompleted;
    if (callback === undefined || event.type !== "blob.upload-completed") {
      throw new Error("expected an upload-completed callback");
    }
    await callback(event.payload);

    expect(scheduleProcessing).toHaveBeenCalledOnce();
  });

  it("requires the callback to carry its server-created intent id", async () => {
    const event = body("blob.upload-completed");
    const uploadDao = dao();

    await handleBlobUpload(
      new Request("https://example.test/api/storage/uploads/handle"),
      deps(event, uploadDao, blob()),
    );
    const callback = capturedOptions().onUploadCompleted;
    if (callback === undefined || event.type !== "blob.upload-completed") {
      throw new Error("expected an upload-completed callback");
    }

    await expect(
      callback({ ...event.payload, tokenPayload: null }),
    ).rejects.toThrow(/valid intent identifier/u);
    expect(uploadDao.completeUpload).not.toHaveBeenCalled();
  });
});
