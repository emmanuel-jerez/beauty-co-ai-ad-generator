import { describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Asset, BlobUploadIntent } from "~/lib/db/db.types";
import type {
  BlobUploadIntentDao,
  PreparedUploadIntent,
} from "~/lib/storage/storage.types";
import {
  blobUploadIntentIdSchema,
  quarantinePathnameSchema,
} from "~/schemas/storage";

import {
  handlePrepareBlobUpload,
  type PrepareBlobUploadDeps,
} from "./api.storage.uploads.prepare.server";

const NOW = new Date("2026-08-20T12:00:00.000Z");
const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const AUTH: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};

function request(body: unknown): Request {
  return new Request("https://example.test/api/storage/uploads/prepare", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function declaredUpload(): Record<string, unknown> {
  return {
    contentType: "image/png",
    size: 512,
    purpose: "library_reference",
    originalFilename: "brand-shot.png",
  };
}

function intent(): BlobUploadIntent {
  return {
    id: blobUploadIntentIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    actorUserId: AUTH.userId,
    assetId: ASSET_ID,
    pathname: quarantinePathnameSchema.parse(
      `quarantine/${ASSET_ID}/original.png`,
    ),
    contentType: "image/png",
    maximumSizeInBytes: 512,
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

function asset(): Asset {
  return {
    id: ASSET_ID,
    createdByUserId: AUTH.userId,
    purpose: "library_reference",
    originalFilename: "brand-shot.png",
    contentType: "image/png",
    sizeInBytes: null,
    checksumSha256: null,
    pixelWidth: null,
    pixelHeight: null,
    processingStatus: "uploading",
    processingRejectionReason: null,
    referenceStatus: "none",
    retentionClass: "temporary",
    approvedAt: null,
    approvedByUserId: null,
    expiresAt: null,
    supersededByAssetId: null,
    generatedFromOutputId: null,
    generatedFromOutputFileId: null,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function prepared(): PreparedUploadIntent {
  return { intent: intent(), asset: asset() };
}

function dao(): BlobUploadIntentDao {
  return {
    create: vi.fn(() => Promise.resolve(prepared())),
    findSignable: vi.fn(),
    markAuthorized: vi.fn(),
    completeUpload: vi.fn(),
    reconcileClaimedUpload: vi.fn(),
    claimExpired: vi.fn(),
    completeExpiration: vi.fn(),
    releaseExpiration: vi.fn(),
  };
}

function deps(uploadDao: BlobUploadIntentDao): PrepareBlobUploadDeps {
  return {
    auth: AUTH,
    dao: uploadDao,
    policy: {
      allowedContentTypes: ["image/png"],
      maximumUploadSizeInBytes: 1024,
      quarantineTtlMs: 24 * 60 * 60 * 1_000,
    },
    now: NOW,
  };
}

async function body(response: Response): Promise<unknown> {
  return response.json();
}

describe("prepare Blob upload route", () => {
  it("creates the declared asset and its intent for an allowed file", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      request(declaredUpload()),
      deps(uploadDao),
    );

    expect(response.status).toBe(201);
    expect(uploadDao.create).toHaveBeenCalledWith({
      actorUserId: AUTH.userId,
      purpose: "library_reference",
      originalFilename: "brand-shot.png",
      contentType: "image/png",
      maximumSizeInBytes: 512,
      expiresAt: new Date("2026-08-20T12:15:00.000Z"),
    });
    expect(await body(response)).toEqual({
      success: true,
      data: {
        id: intent().id,
        assetId: ASSET_ID,
        pathname: intent().pathname,
        contentType: "image/png",
        maximumSizeInBytes: 512,
        expiresAt: "2026-08-20T12:15:00.000Z",
      },
    });
  });

  it("rejects an upload with no declared purpose before writing", async () => {
    const uploadDao = dao();
    const { purpose, ...undeclared } = declaredUpload();
    void purpose;
    const response = await handlePrepareBlobUpload(
      request(undeclared),
      deps(uploadDao),
    );

    expect(response.status).toBe(400);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });

  it("rejects a purpose outside the asset vocabulary before writing", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      request({ ...declaredUpload(), purpose: "generated_output" }),
      deps(uploadDao),
    );

    expect(response.status).toBe(400);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });

  it("rejects a blank original filename before writing", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      request({ ...declaredUpload(), originalFilename: "   " }),
      deps(uploadDao),
    );

    expect(response.status).toBe(400);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });

  it("rejects a deployment-disabled content type before writing", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      request({ ...declaredUpload(), contentType: "image/jpeg" }),
      deps(uploadDao),
    );

    expect(response.status).toBe(400);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });

  it("rejects a file over the configured limit", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      request({ ...declaredUpload(), size: 1025 }),
      deps(uploadDao),
    );

    expect(response.status).toBe(413);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON without writing", async () => {
    const uploadDao = dao();
    const response = await handlePrepareBlobUpload(
      new Request("https://example.test/api/storage/uploads/prepare", {
        method: "POST",
        body: "{",
      }),
      deps(uploadDao),
    );

    expect(response.status).toBe(400);
    expect(uploadDao.create).not.toHaveBeenCalled();
  });
});
