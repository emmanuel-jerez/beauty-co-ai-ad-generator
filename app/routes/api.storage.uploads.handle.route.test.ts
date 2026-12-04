import { readFileSync } from "node:fs";
import { inspect } from "node:util";

import { RouterContextProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { HandleUploadPresignedBody } from "@vercel/blob/client";

const mocks = vi.hoisted(() => ({
  waitUntil: vi.fn(),
  requireAccess: vi.fn(),
  getDatabase: vi.fn(),
  createBlobGateway: vi.fn(),
  getBlobOidcCredentials: vi.fn(),
  getBlobWebhookPublicKey: vi.fn(),
  getStoragePolicy: vi.fn(),
  createBlobUploadIntentDao: vi.fn(),
  handleBlobUpload: vi.fn(),
  dispatchImmediateAssetProcessing: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("~/lib/auth/access-scopes.server", () => ({
  requireAccess: mocks.requireAccess,
}));
vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("~/lib/storage/blob.server", () => ({
  createBlobGateway: mocks.createBlobGateway,
}));
vi.mock("~/lib/storage/storage-env.server", () => ({
  getBlobOidcCredentials: mocks.getBlobOidcCredentials,
  getBlobWebhookPublicKey: mocks.getBlobWebhookPublicKey,
}));
vi.mock("~/lib/storage/storage-policy.server", () => ({
  getStoragePolicy: mocks.getStoragePolicy,
}));
vi.mock("~/lib/storage/upload-intent.server", () => ({
  createBlobUploadIntentDao: mocks.createBlobUploadIntentDao,
}));
vi.mock("./api.storage.uploads.handle.server", () => ({
  handleBlobUpload: mocks.handleBlobUpload,
}));
vi.mock("./api.storage.uploads.handle.processing.server", () => ({
  dispatchImmediateAssetProcessing: mocks.dispatchImmediateAssetProcessing,
}));

const { action, config } = await import("./api.storage.uploads.handle");
const { IMMEDIATE_ASSET_PROCESSING_POLICY } =
  await import("./api.storage.uploads.handle.policy");

const AUTH: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};
const PATHNAME = "quarantine/11111111-1111-4111-8111-111111111111/original.png";
const INTENT_ID = "33333333-3333-4333-8333-333333333333";
/** Stands in for the write token a Blob client error would be carrying. */
const SENTINEL = "vercel_blob_rw_store_example_secret";

function event(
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
  return {
    type,
    payload: {
      blob: {
        url: "https://store.private.blob.vercel-storage.com/object",
        downloadUrl:
          "https://store.private.blob.vercel-storage.com/object?download=1",
        pathname: PATHNAME,
        contentType: "image/png",
        contentDisposition: "inline",
        etag: "etag-example",
      },
      tokenPayload: INTENT_ID,
    },
  };
}

function actionArgs(body: string): Parameters<typeof action>[0] {
  const url = new URL("https://example.test/api/storage/uploads/handle");
  return {
    request: new Request(url, {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
    }),
    params: {},
    url,
    pattern: "/api/storage/uploads/handle",
    context: new RouterContextProvider(),
  };
}

async function responseBody(response: Response): Promise<unknown> {
  return response.json();
}

/**
 * Both failure paths log what they caught, and what they caught came from a
 * provider's SDK. Reading the line back is how these tests check that the
 * shared reader (`app/lib/observability/failure-log.server.ts`) is what stands
 * between that error and the log.
 */
function captureErrorLog(): () => string {
  const logged: Array<unknown> = [];
  vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
    logged.push(...args);
  });
  return () => logged.map((entry) => inspect(entry, { depth: null })).join(" ");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAccess.mockResolvedValue(AUTH);
  mocks.getBlobOidcCredentials.mockReturnValue({
    oidcToken: "request-oidc",
    storeId: "store_example",
  });
  mocks.getBlobWebhookPublicKey.mockReturnValue("public-key");
  mocks.getStoragePolicy.mockReturnValue({
    allowedContentTypes: ["image/png"],
    maximumUploadSizeInBytes: 1024,
    quarantineTtlMs: 86_400_000,
  });
  mocks.getDatabase.mockReturnValue({});
  mocks.createBlobGateway.mockReturnValue({});
  mocks.createBlobUploadIntentDao.mockReturnValue({});
  mocks.handleBlobUpload.mockResolvedValue(Response.json({ signed: true }));
  mocks.dispatchImmediateAssetProcessing.mockResolvedValue({
    claimed: 1,
    dispatched: 1,
    retried: 0,
    failed: 0,
  });
});

describe("public Blob protocol route", () => {
  it("declares a parser-visible budget for one background processing attempt", () => {
    const source = readFileSync(
      new URL("./api.storage.uploads.handle.ts", import.meta.url),
      "utf8",
    );

    expect(config.maxDuration).toBe(
      IMMEDIATE_ASSET_PROCESSING_POLICY.maxDurationSeconds,
    );
    expect(source).toMatch(/export const config = \{ maxDuration: 300 \};/u);
  });

  it("rejects malformed JSON before authentication or storage access", async () => {
    const response = await action(actionArgs("{"));

    expect(response.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.getBlobOidcCredentials).not.toHaveBeenCalled();
  });

  it("rejects a message outside Vercel's upload protocol", async () => {
    const response = await action(
      actionArgs(JSON.stringify({ type: "other" })),
    );

    expect(response.status).toBe(400);
    expect(await responseBody(response)).toEqual({
      success: false,
      error: "invalid upload protocol message",
    });
    expect(mocks.requireAccess).not.toHaveBeenCalled();
  });

  it("requires Clerk for grant issuance and passes the verified actor onward", async () => {
    const requestEvent = event("blob.generate-presigned-url");
    const response = await action(actionArgs(JSON.stringify(requestEvent)));

    expect(response.status).toBe(200);
    expect(mocks.requireAccess).toHaveBeenCalledOnce();
    expect(mocks.handleBlobUpload).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({ auth: AUTH, body: requestEvent }),
    );
  });

  it("does not swallow a Clerk redirect or denial", async () => {
    const denial = new Response("forbidden", { status: 403 });
    mocks.requireAccess.mockRejectedValue(denial);

    await expect(
      action(actionArgs(JSON.stringify(event("blob.generate-presigned-url")))),
    ).rejects.toBe(denial);
    expect(mocks.handleBlobUpload).not.toHaveBeenCalled();
  });

  it("fails closed and sanitizes missing storage configuration", async () => {
    const errorLog = captureErrorLog();
    mocks.getBlobOidcCredentials.mockImplementation(() => {
      throw Object.assign(new Error("VERCEL_OIDC_TOKEN missing"), {
        token: SENTINEL,
      });
    });

    const response = await action(
      actionArgs(JSON.stringify(event("blob.generate-presigned-url"))),
    );

    expect(response.status).toBe(500);
    expect(await responseBody(response)).toEqual({
      success: false,
      error: "upload service is unavailable",
    });
    expect(mocks.handleBlobUpload).not.toHaveBeenCalled();
    expect(errorLog()).toContain(
      "[storage/upload] configuration failed: VERCEL_OIDC_TOKEN missing",
    );
    expect(errorLog()).not.toContain(SENTINEL);
  });

  it("returns a client error for a rejected grant without exposing detail", async () => {
    const errorLog = captureErrorLog();
    mocks.handleBlobUpload.mockRejectedValue(
      new Error("private pathname", {
        cause: new Error(`upload rejected: ${SENTINEL}`),
      }),
    );

    const response = await action(
      actionArgs(JSON.stringify(event("blob.generate-presigned-url"))),
    );

    expect(response.status).toBe(400);
    expect(await responseBody(response)).toEqual({
      success: false,
      error: "upload request failed",
    });
    // Neither the caller nor the log learns anything the provider attached.
    expect(errorLog()).toContain(
      "[storage/upload] protocol request failed: private pathname",
    );
    expect(errorLog()).not.toContain(SENTINEL);
  });

  it("keeps callback failures retryable and bypasses Clerk", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.handleBlobUpload.mockRejectedValue(new Error("database unavailable"));

    const response = await action(
      actionArgs(JSON.stringify(event("blob.upload-completed"))),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.requireAccess).not.toHaveBeenCalled();
  });

  it("registers immediate processing after the signed callback commits", async () => {
    const callbackEvent = event("blob.upload-completed");
    const response = await action(actionArgs(JSON.stringify(callbackEvent)));
    const passed = mocks.handleBlobUpload.mock.calls[0]?.[1];
    if (passed === undefined) throw new Error("expected upload dependencies");

    passed.scheduleProcessing();
    const background = mocks.waitUntil.mock.calls[0]?.[0];
    if (!(background instanceof Promise)) {
      throw new Error("expected a registered background promise");
    }
    await background;

    expect(response.status).toBe(200);
    expect(mocks.dispatchImmediateAssetProcessing).toHaveBeenCalledWith({
      database: {},
      blob: {},
      policy: {
        allowedContentTypes: ["image/png"],
        maximumUploadSizeInBytes: 1024,
        quarantineTtlMs: 86_400_000,
      },
    });
    expect(mocks.waitUntil).toHaveBeenCalledOnce();
  });

  it("keeps a background dispatch failure out of callback success and logs safely", async () => {
    const errorLog = captureErrorLog();
    mocks.dispatchImmediateAssetProcessing.mockRejectedValue(
      Object.assign(new Error("dispatcher unavailable"), { token: SENTINEL }),
    );
    const callbackEvent = event("blob.upload-completed");
    const response = await action(actionArgs(JSON.stringify(callbackEvent)));
    const passed = mocks.handleBlobUpload.mock.calls[0]?.[1];
    if (passed === undefined) throw new Error("expected upload dependencies");

    passed.scheduleProcessing();
    const background = mocks.waitUntil.mock.calls[0]?.[0];
    if (!(background instanceof Promise)) {
      throw new Error("expected a registered background promise");
    }
    await background;

    expect(response.status).toBe(200);
    expect(errorLog()).toContain(
      "[storage/upload-processing] immediate dispatch failed: dispatcher unavailable",
    );
    expect(errorLog()).not.toContain(SENTINEL);
  });

  it("keeps a background registration failure out of callback success", async () => {
    const errorLog = captureErrorLog();
    mocks.waitUntil.mockImplementation(() => {
      throw new Error("request context unavailable");
    });
    const callbackEvent = event("blob.upload-completed");
    const response = await action(actionArgs(JSON.stringify(callbackEvent)));
    const passed = mocks.handleBlobUpload.mock.calls[0]?.[1];
    if (passed === undefined) throw new Error("expected upload dependencies");

    passed.scheduleProcessing();
    await vi.waitFor(() => {
      expect(mocks.dispatchImmediateAssetProcessing).toHaveBeenCalledOnce();
    });

    expect(response.status).toBe(200);
    expect(errorLog()).toContain(
      "[storage/upload-processing] background registration failed: request context unavailable",
    );
  });
});
