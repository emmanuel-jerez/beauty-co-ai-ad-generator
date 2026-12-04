import { Buffer } from "node:buffer";

import * as Redacted from "effect/Redacted";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  generatedOutputPathnameSchema,
  type GeneratedOutputPathname,
} from "~/schemas/generation";
import {
  derivativePathnameSchema,
  quarantinePathnameSchema,
  type DerivativePathname,
  type QuarantinePathname,
} from "~/schemas/storage";

function quarantine(value: string): QuarantinePathname {
  return quarantinePathnameSchema.parse(value);
}

function derivative(value: string): DerivativePathname {
  return derivativePathnameSchema.parse(value);
}

function generated(value: string): GeneratedOutputPathname {
  return generatedOutputPathnameSchema.parse(value);
}

const GENERATED_PATH = generated(
  "generated/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333.png",
);

const mocks = vi.hoisted(() => ({
  BlobError: class BlobError extends Error {},
  BlobNotFoundError: class BlobNotFoundError extends Error {},
  BlobRequestAbortedError: class BlobRequestAbortedError extends Error {},
  BlobServiceNotAvailable: class BlobServiceNotAvailable extends Error {},
  BlobServiceRateLimited: class BlobServiceRateLimited extends Error {},
  BlobUnknownError: class BlobUnknownError extends Error {},
  del: vi.fn(),
  head: vi.fn(),
  get: vi.fn(),
  issueSignedToken: vi.fn(),
  presignUrl: vi.fn(),
  put: vi.fn(),
}));

Object.setPrototypeOf(
  mocks.BlobNotFoundError.prototype,
  mocks.BlobError.prototype,
);
Object.setPrototypeOf(
  mocks.BlobRequestAbortedError.prototype,
  mocks.BlobError.prototype,
);
Object.setPrototypeOf(
  mocks.BlobServiceNotAvailable.prototype,
  mocks.BlobError.prototype,
);
Object.setPrototypeOf(
  mocks.BlobServiceRateLimited.prototype,
  mocks.BlobError.prototype,
);
Object.setPrototypeOf(
  mocks.BlobUnknownError.prototype,
  mocks.BlobError.prototype,
);

vi.mock("@vercel/blob", () => mocks);

const { createBlobGateway } = await import("./blob.server");
const { BlobGatewayError } = await import("./blob-errors.server");

/**
 * The gateway takes the token redacted and unwraps it per SDK call, so the
 * fixture holds a `Redacted` and the assertions below name the raw value. Those
 * two facts together are what proves the unwrap happens at the call and not
 * somewhere earlier.
 */
const OIDC_TOKEN = "request-scoped-oidc";
const CREDENTIALS = {
  oidcToken: Redacted.make(OIDC_TOKEN),
  storeId: "store_example",
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("OIDC Blob gateway", () => {
  it("passes the OIDC pair and exact constraints when issuing a token", async () => {
    mocks.issueSignedToken.mockResolvedValue({
      delegationToken: "delegation",
      clientSigningToken: "signing",
      validUntil: 123,
    });

    await createBlobGateway(CREDENTIALS).issueUploadToken({
      pathname: quarantine(
        "quarantine/11111111-1111-4111-8111-111111111111/original.png",
      ),
      contentType: "image/png",
      maximumSizeInBytes: 1024,
      validUntil: 123,
    });

    expect(mocks.issueSignedToken).toHaveBeenCalledWith({
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      pathname: quarantine(
        "quarantine/11111111-1111-4111-8111-111111111111/original.png",
      ),
      operations: ["put"],
      validUntil: 123,
      allowedContentTypes: ["image/png"],
      maximumSizeInBytes: 1024,
    });
  });

  it("passes explicit credentials and optimistic concurrency to deletes", async () => {
    mocks.del.mockResolvedValue(undefined);

    await createBlobGateway(CREDENTIALS).delete(
      quarantine("quarantine/example"),
      "etag",
    );

    expect(mocks.del).toHaveBeenCalledWith("quarantine/example", {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      ifMatch: "etag",
    });
  });

  it("reuses one server-held read delegation for exact private URLs", async () => {
    mocks.issueSignedToken.mockResolvedValue({
      delegationToken: "read-delegation",
      clientSigningToken: "read-signing",
      validUntil: 10_000,
    });
    mocks.presignUrl
      .mockResolvedValueOnce({ presignedUrl: "https://private/one" })
      .mockResolvedValueOnce({ presignedUrl: "https://private/two" });
    const gateway = createBlobGateway(CREDENTIALS);

    await expect(
      gateway.createReadGrant(derivative("previews/one.webp"), 9_000),
    ).resolves.toEqual({
      url: "https://private/one",
      validUntil: 9_000,
    });
    await expect(
      gateway.createReadGrant(derivative("previews/two.webp"), 12_000),
    ).resolves.toEqual({
      url: "https://private/two",
      validUntil: 10_000,
    });

    expect(mocks.issueSignedToken).toHaveBeenCalledOnce();
    expect(mocks.issueSignedToken).toHaveBeenCalledWith({
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      pathname: "*",
      operations: ["get"],
    });
    expect(mocks.presignUrl).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ delegationToken: "read-delegation" }),
      {
        access: "private",
        operation: "get",
        pathname: derivative("previews/one.webp"),
        validUntil: 9_000,
      },
    );
    expect(mocks.presignUrl).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      expect.objectContaining({
        pathname: derivative("previews/two.webp"),
        validUntil: 10_000,
      }),
    );
  });

  it("uses the one-hour delegation ceiling when a read expiry is omitted", async () => {
    mocks.issueSignedToken.mockResolvedValue({
      delegationToken: "read-delegation",
      clientSigningToken: "read-signing",
      validUntil: 10_000,
    });
    mocks.presignUrl.mockResolvedValue({
      presignedUrl: "https://private/one",
    });

    await expect(
      createBlobGateway(CREDENTIALS).createReadGrant(
        derivative("previews/one.webp"),
      ),
    ).resolves.toEqual({ url: "https://private/one", validUntil: 10_000 });
  });

  it("mints an exact-path read grant for a validated generated raster", async () => {
    mocks.issueSignedToken.mockResolvedValue({
      delegationToken: "read-delegation",
      clientSigningToken: "read-signing",
      validUntil: 10_000,
    });
    mocks.presignUrl.mockResolvedValue({
      presignedUrl: "https://private/generated",
    });

    await expect(
      createBlobGateway(CREDENTIALS).createReadGrant(GENERATED_PATH, 9_000),
    ).resolves.toEqual({
      url: "https://private/generated",
      validUntil: 9_000,
    });
    expect(mocks.presignUrl).toHaveBeenCalledWith(expect.any(Object), {
      access: "private",
      operation: "get",
      pathname: GENERATED_PATH,
      validUntil: 9_000,
    });
  });

  it("writes generated bytes once with the caller's deadline at the exact private pathname", async () => {
    mocks.put.mockResolvedValue({});
    const bytes = Uint8Array.from([1, 2, 3]);
    const signal = new AbortController().signal;

    await createBlobGateway(CREDENTIALS).writeGeneratedBytes(
      {
        pathname: GENERATED_PATH,
        contentType: "image/png",
        bytes,
      },
      signal,
    );

    expect(mocks.put).toHaveBeenCalledWith(GENERATED_PATH, Buffer.from(bytes), {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      abortSignal: signal,
      access: "private",
      contentType: "image/png",
      addRandomSuffix: false,
      allowOverwrite: false,
    });
  });

  it("refuses a malformed pathname inside the generated prefix", async () => {
    const malformed = "generated/not-an-owned-layout.png";

    await expect(
      createBlobGateway(CREDENTIALS).writeGeneratedBytes({
        // @ts-expect-error — runtime defense must reject a forged brand.
        pathname: malformed,
        contentType: "image/png",
        bytes: Uint8Array.from([1]),
      }),
    ).rejects.toThrow(/generated output pathname/iu);
    await expect(
      // @ts-expect-error — runtime defense must reject a forged brand.
      createBlobGateway(CREDENTIALS).createReadGrant(malformed),
    ).rejects.toThrow(/only a safe derivative or generated output/iu);
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.presignUrl).not.toHaveBeenCalled();
  });

  // Product brief §14: a presigned URL may only ever point at bytes this
  // application re-encoded. The parameter type says so, and this proves the
  // implementation says so too — a brand is one `parse` away from any string,
  // and the whole point of a private store is that nothing signs an original.
  it("refuses to sign anything outside the previews prefix", async () => {
    await expect(
      createBlobGateway(CREDENTIALS).createReadGrant(
        derivative(
          "quarantine/11111111-1111-4111-8111-111111111111/original.png",
        ),
      ),
    ).rejects.toThrowError(/only a safe derivative or generated output/iu);

    expect(mocks.issueSignedToken).not.toHaveBeenCalled();
    expect(mocks.presignUrl).not.toHaveBeenCalled();
  });

  it("treats an already-absent blob as a successful idempotent delete", async () => {
    mocks.del.mockRejectedValue(new mocks.BlobNotFoundError());

    await expect(
      createBlobGateway(CREDENTIALS).delete(
        quarantine("quarantine/example"),
        "etag",
      ),
    ).resolves.toBeUndefined();
  });

  it("distinguishes an absent object while reconciling an expired intent", async () => {
    mocks.head.mockRejectedValue(new mocks.BlobNotFoundError());

    await expect(
      createBlobGateway(CREDENTIALS).headIfExists(
        quarantine("quarantine/example"),
      ),
    ).resolves.toBeNull();
  });

  it("surfaces reconciliation HEAD failures other than absence", async () => {
    mocks.head.mockRejectedValue(new Error("storage unavailable"));

    await expect(
      createBlobGateway(CREDENTIALS).headIfExists(
        quarantine("quarantine/example"),
      ),
    ).rejects.toThrow("storage unavailable");
  });

  it("surfaces delete failures other than an already-absent blob", async () => {
    mocks.del.mockRejectedValue(new Error("storage unavailable"));

    await expect(
      createBlobGateway(CREDENTIALS).delete(
        quarantine("quarantine/example"),
        "etag",
      ),
    ).rejects.toThrow("storage unavailable");
  });

  it.each([
    [mocks.BlobServiceNotAvailable, "transient"],
    [mocks.BlobRequestAbortedError, "transient"],
    [mocks.BlobError, "terminal"],
  ] as const)(
    "classifies a recognized Blob failure as %s",
    async (Failure, classification) => {
      mocks.del.mockRejectedValue(new Failure());

      const rejection = createBlobGateway(CREDENTIALS).delete(
        quarantine("quarantine/example"),
        "etag",
      );
      await expect(rejection).rejects.toBeInstanceOf(BlobGatewayError);
      await expect(rejection).rejects.toMatchObject({ classification });
    },
  );
});

describe("reading an original for processing", () => {
  interface StoredObject {
    readonly statusCode: 200;
    readonly stream: ReadableStream<Uint8Array> | null;
    readonly headers: Headers;
    readonly blob: Record<string, unknown>;
  }

  function stored(
    bytes: Uint8Array<ArrayBuffer>,
    size: number = bytes.byteLength,
  ): StoredObject {
    return {
      statusCode: 200,
      stream: new Response(bytes).body,
      headers: new Headers(),
      blob: {
        url: "https://store.private.blob.vercel-storage.com/object",
        downloadUrl:
          "https://store.private.blob.vercel-storage.com/object?download=1",
        pathname: quarantine("quarantine/asset/original.png"),
        contentDisposition: "inline",
        cacheControl: "public, max-age=60",
        uploadedAt: new Date("2026-08-23T00:00:00.000Z"),
        etag: "etag-original",
        contentType: "image/png",
        size,
      },
    };
  }

  it("reads the bytes with the OIDC pair and mints no URL at all", async () => {
    mocks.get.mockResolvedValue(stored(new Uint8Array([1, 2, 3])));

    const bytes = await createBlobGateway(CREDENTIALS).readBytes(
      quarantine("quarantine/asset/original.png"),
      1024,
    );

    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(mocks.get).toHaveBeenCalledWith("quarantine/asset/original.png", {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      access: "private",
      useCache: false,
    });
    // §14's rule is structural here rather than reviewed: nothing on this path
    // asks for a signed URL, so no original can ever have one.
    expect(mocks.issueSignedToken).not.toHaveBeenCalled();
    expect(mocks.presignUrl).not.toHaveBeenCalled();
  });

  it("refuses an object the store reports as over the limit", async () => {
    mocks.get.mockResolvedValue(stored(new Uint8Array([1, 2, 3]), 99_999));

    const rejection = createBlobGateway(CREDENTIALS).readBytes(
      quarantine("quarantine/asset/original.png"),
      1024,
    );

    await expect(rejection).rejects.toBeInstanceOf(BlobGatewayError);
    await expect(rejection).rejects.toMatchObject({
      classification: "terminal",
      operation: "read",
    });
  });

  it("refuses a body that is over the limit whatever the metadata claimed", async () => {
    mocks.get.mockResolvedValue(stored(new Uint8Array([1, 2, 3, 4, 5]), 1));

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        2,
      ),
    ).rejects.toMatchObject({ classification: "terminal" });
  });

  it("treats an absent object as terminal rather than something to retry", async () => {
    mocks.get.mockResolvedValue(null);

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toMatchObject({ classification: "terminal", operation: "read" });
  });

  // `get` is the one operation in this SDK that does not raise its typed
  // errors: it fetches directly and throws a bare `BlobError` carrying the
  // status in its message. These are the shapes it can actually produce, which
  // is why none of them is a `BlobServiceRateLimited`.
  it.each([
    ["Vercel Blob: Failed to fetch blob: 503 Service Unavailable", "transient"],
    ["Vercel Blob: Failed to fetch blob: 429 Too Many Requests", "transient"],
    ["Vercel Blob: Failed to fetch blob: 408 Request Timeout", "transient"],
    ["Vercel Blob: Failed to fetch blob: 403 Forbidden", "terminal"],
    ["Vercel Blob: Failed to fetch blob: 400 Bad Request", "terminal"],
  ] as const)("classifies %s as %s", async (message, classification) => {
    mocks.get.mockRejectedValue(new mocks.BlobError(message));

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toMatchObject({ classification, operation: "read" });
  });

  it("retries a store failure whose message it cannot read a status out of", async () => {
    // The SDK could reword this at any release. Refusing an upload forever
    // because a message changed is the worse of the two ways to be wrong, and
    // the outbox bounds the retrying.
    mocks.get.mockRejectedValue(
      new mocks.BlobError("Vercel Blob: Response body is null"),
    );

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toMatchObject({ classification: "transient", operation: "read" });
  });

  it("refuses to call the store without a pathname", async () => {
    // What makes the classification above safe: the one argument mistake `get`
    // could report as a `BlobError` cannot reach it, so every `BlobError` that
    // does is the store answering.
    await expect(
      // @ts-expect-error — the runtime guard remains pinned for JavaScript callers.
      createBlobGateway(CREDENTIALS).readBytes("", 1024),
    ).rejects.toThrow("cannot be read without a pathname");
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("treats a lost connection as the network rather than the request", async () => {
    mocks.get.mockRejectedValue(
      new TypeError("fetch failed", { cause: new Error("read ECONNRESET") }),
    );

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toMatchObject({ classification: "transient", operation: "read" });
  });

  it("classifies a body that ends mid-stream", async () => {
    mocks.get.mockResolvedValue({
      ...stored(new Uint8Array([1])),
      stream: new ReadableStream({
        start(controller) {
          controller.error(new TypeError("terminated"));
        },
      }),
    });

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toMatchObject({ classification: "transient", operation: "read" });
  });

  it("leaves a mistake in this repository as a mistake", async () => {
    mocks.get.mockRejectedValue(
      new TypeError("pathname.replace is not a function"),
    );

    await expect(
      createBlobGateway(CREDENTIALS).readBytes(
        quarantine("quarantine/asset/original.png"),
        1024,
      ),
    ).rejects.toThrow("pathname.replace is not a function");
  });
});

describe("storing a derivative", () => {
  it("writes it privately at the pathname it was given, overwriting deliberately", async () => {
    mocks.put.mockResolvedValue({
      pathname: derivative("previews/asset/preview.webp"),
    });

    await createBlobGateway(CREDENTIALS).writeBytes({
      pathname: derivative("previews/asset/preview.webp"),
      contentType: "image/webp",
      bytes: new Uint8Array([7, 7, 7]),
    });

    expect(mocks.put).toHaveBeenCalledWith(
      "previews/asset/preview.webp",
      expect.anything(),
      {
        oidcToken: OIDC_TOKEN,
        storeId: CREDENTIALS.storeId,
        access: "private",
        contentType: "image/webp",
        addRandomSuffix: false,
        allowOverwrite: true,
      },
    );
  });

  it("sends exactly the bytes it was handed", async () => {
    mocks.put.mockResolvedValue({
      pathname: derivative("previews/asset/preview.webp"),
    });

    await createBlobGateway(CREDENTIALS).writeBytes({
      pathname: derivative("previews/asset/preview.webp"),
      contentType: "image/webp",
      bytes: new Uint8Array([7, 8, 9]),
    });

    const body: unknown = vi.mocked(mocks.put).mock.calls[0]?.[1];
    expect(body).toBeInstanceOf(Uint8Array);
    expect(body).toEqual(Buffer.from([7, 8, 9]));
  });

  it("classifies a recognized store failure and hides the provider's message", async () => {
    mocks.put.mockRejectedValue(new mocks.BlobServiceRateLimited());

    const rejection = createBlobGateway(CREDENTIALS).writeBytes({
      pathname: derivative("previews/asset/preview.webp"),
      contentType: "image/webp",
      bytes: new Uint8Array([1]),
    });

    await expect(rejection).rejects.toBeInstanceOf(BlobGatewayError);
    await expect(rejection).rejects.toMatchObject({
      classification: "transient",
      operation: "write",
    });
  });

  it("counts a dropped connection as worth another attempt", async () => {
    // The SDK retries this itself and then rethrows the raw rejection, so an
    // unrecognized one would reach the caller as a defect and fail a whole
    // scheduled sweep for one object.
    mocks.put.mockRejectedValue(
      new TypeError("fetch failed", { cause: new Error("ECONNRESET") }),
    );

    await expect(
      createBlobGateway(CREDENTIALS).writeBytes({
        pathname: derivative("previews/asset/preview.webp"),
        contentType: "image/webp",
        bytes: new Uint8Array([1]),
      }),
    ).rejects.toMatchObject({
      classification: "transient",
      operation: "write",
    });
  });

  it("leaves an unrecognized store failure alone rather than dressing it up", async () => {
    mocks.put.mockRejectedValue(new Error("something the SDK does not export"));

    await expect(
      createBlobGateway(CREDENTIALS).writeBytes({
        pathname: derivative("previews/asset/preview.webp"),
        contentType: "image/webp",
        bytes: new Uint8Array([1]),
      }),
    ).rejects.toThrow("something the SDK does not export");
  });
});

/**
 * Which operations can be called off, and which deliberately cannot.
 *
 * The four below are the ones a scheduled Effect program runs, so each is
 * capable of being interrupted by a per-attempt deadline or a cron invocation
 * winding down. The signal is what makes that interruption reach the store
 * rather than stopping at the fiber: without it the SDK's own retry ladder —
 * ten attempts with doubling backoff — keeps running against nobody.
 *
 * The exact-object assertions elsewhere in this file are the other half of the
 * rule: a caller that passes no signal produces options with no `abortSignal`
 * property at all, rather than one set to `undefined`.
 */
describe("cancelling an operation in flight", () => {
  it("hands the signal to the store when inspecting an object", async () => {
    const controller = new AbortController();
    mocks.head.mockResolvedValue({ etag: "etag-original" });

    await createBlobGateway(CREDENTIALS).headIfExists(
      quarantine("quarantine/example"),
      controller.signal,
    );

    expect(mocks.head).toHaveBeenCalledWith("quarantine/example", {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      abortSignal: controller.signal,
    });
  });

  it("hands the signal to the store when deleting an object", async () => {
    const controller = new AbortController();
    mocks.del.mockResolvedValue(undefined);

    await createBlobGateway(CREDENTIALS).delete(
      quarantine("quarantine/example"),
      "etag",
      controller.signal,
    );

    expect(mocks.del).toHaveBeenCalledWith("quarantine/example", {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      abortSignal: controller.signal,
      ifMatch: "etag",
    });
  });

  it("hands the signal to the store when reading an original", async () => {
    const controller = new AbortController();
    mocks.get.mockResolvedValue({
      statusCode: 200,
      stream: new Blob([new Uint8Array([1])]).stream(),
      blob: { size: 1 },
    });

    await createBlobGateway(CREDENTIALS).readBytes(
      quarantine("quarantine/asset/original.png"),
      1024,
      controller.signal,
    );

    expect(mocks.get).toHaveBeenCalledWith("quarantine/asset/original.png", {
      oidcToken: OIDC_TOKEN,
      storeId: CREDENTIALS.storeId,
      abortSignal: controller.signal,
      access: "private",
      useCache: false,
    });
  });

  it("hands the signal to the store when writing a derivative", async () => {
    const controller = new AbortController();
    mocks.put.mockResolvedValue({
      pathname: derivative("previews/asset/preview.webp"),
    });

    await createBlobGateway(CREDENTIALS).writeBytes(
      {
        pathname: derivative("previews/asset/preview.webp"),
        contentType: "image/webp",
        bytes: new Uint8Array([7]),
      },
      controller.signal,
    );

    expect(mocks.put).toHaveBeenCalledWith(
      "previews/asset/preview.webp",
      expect.anything(),
      {
        oidcToken: OIDC_TOKEN,
        storeId: CREDENTIALS.storeId,
        abortSignal: controller.signal,
        access: "private",
        contentType: "image/webp",
        addRandomSuffix: false,
        allowOverwrite: true,
      },
    );
  });

  it("keeps the browser-facing operations out of the arrangement", () => {
    // Not an oversight to be tidied up later. `issueUploadToken`,
    // `createReadGrant`, and `head` are called from a loader or an action while
    // a browser waits on the response, where there is no fiber to interrupt and
    // therefore no signal to pass. Adding one would invite a caller to invent a
    // cancellation the request lifecycle does not have.
    const gateway = createBlobGateway(CREDENTIALS);

    expect(gateway.issueUploadToken.length).toBe(1);
    expect(gateway.createReadGrant.length).toBe(2);
    expect(gateway.head.length).toBe(1);
  });
});
