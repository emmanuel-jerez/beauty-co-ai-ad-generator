/**
 * The browser half of the storage boundary, exercised in the jsdom project.
 *
 * It lives here rather than beside the unit suites because of what the root
 * Vitest config inherits: React Router's Vite plugin, whose `dot-client`
 * transform replaces every export of a `.client` module with `undefined` in a
 * server environment. Under the unit project this module is therefore not
 * merely untested — it is untestable, and every import of it reads as
 * `undefined`. `vitest.render.config.ts` carries no such plugin, so this is the
 * one project that can load the real thing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { assetPurposeSchema } from "~/schemas/asset";
import {
  preparedBlobUploadSchema,
  type PreparedBlobUpload,
} from "~/schemas/storage";

const mocks = vi.hoisted(() => ({ uploadPresigned: vi.fn() }));

vi.mock("@vercel/blob/client", () => mocks);

const { uploadPreparedBlob, uploadPrivateBlob } =
  await import("./upload.client");
const { BlobUploadError } = await import("./upload-errors");

const PURPOSE = assetPurposeSchema.parse("library_reference");

const PREPARED: PreparedBlobUpload = preparedBlobUploadSchema.parse({
  id: "11111111-1111-4111-8111-111111111111",
  assetId: "22222222-2222-4222-8222-222222222222",
  pathname: "quarantine/22222222-2222-4222-8222-222222222222/original.png",
  contentType: "image/png",
  maximumSizeInBytes: 1024,
  expiresAt: "2026-08-24T14:18:09.000Z",
});

function pngFile(name = "hero.png"): File {
  return new File(["bytes"], name, { type: "image/png" });
}

function preparedResponse(): Response {
  return Response.json({ success: true, data: PREPARED }, { status: 201 });
}

beforeEach(() => {
  mocks.uploadPresigned.mockReset();
  vi.unstubAllGlobals();
});

describe("preparing a browser upload", () => {
  it("declares the purpose and the original filename to the server", async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit): Promise<Response> =>
        preparedResponse(),
    );
    vi.stubGlobal("fetch", fetchMock);
    mocks.uploadPresigned.mockResolvedValue({ pathname: PREPARED.pathname });

    await uploadPrivateBlob(pngFile(), PURPOSE);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/storage/uploads/prepare",
      expect.objectContaining({ method: "POST" }),
    );
    const sent: RequestInit | undefined = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(sent?.body))).toEqual({
      contentType: "image/png",
      size: 5,
      purpose: "library_reference",
      originalFilename: "hero.png",
    });
  });

  // The allowlist is enforced by the prepare route. Refusing here as well keeps
  // a file the deployment cannot process from costing a request at all.
  it("refuses a type the shared schema does not admit before asking", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      uploadPrivateBlob(
        new File(["x"], "notes.pdf", { type: "application/pdf" }),
        PURPOSE,
      ),
    ).rejects.toBeInstanceOf(BlobUploadError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses when the server declines to prepare the upload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { success: false, error: "content type is not allowed" },
          { status: 400 },
        ),
      ),
    );

    await expect(uploadPrivateBlob(pngFile(), PURPOSE)).rejects.toThrowError(
      "The upload could not be prepared.",
    );
    expect(mocks.uploadPresigned).not.toHaveBeenCalled();
  });

  it("refuses a success envelope whose data is not a prepared upload", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ success: true, data: { id: "nope" } }, { status: 201 }),
      ),
    );

    await expect(uploadPrivateBlob(pngFile(), PURPOSE)).rejects.toThrowError(
      "The upload could not be prepared.",
    );
  });
});

describe("sending the bytes", () => {
  // The server-created pathname and the declared type are the intent; a file
  // that no longer matches it must not be sent against that grant.
  it("refuses a file that no longer matches its intent", async () => {
    await expect(
      uploadPreparedBlob(
        new File(["x"], "hero.webp", { type: "image/webp" }),
        PREPARED,
      ),
    ).rejects.toThrowError("does not match its upload intent");
    expect(mocks.uploadPresigned).not.toHaveBeenCalled();
  });

  it("refuses a file larger than the intent authorized", async () => {
    await expect(
      uploadPreparedBlob(pngFile(), { ...PREPARED, maximumSizeInBytes: 1 }),
    ).rejects.toThrowError("does not match its upload intent");
    expect(mocks.uploadPresigned).not.toHaveBeenCalled();
  });

  it("uploads to the server-created pathname under its own content type", async () => {
    mocks.uploadPresigned.mockResolvedValue({ pathname: PREPARED.pathname });

    await uploadPreparedBlob(pngFile(), PREPARED);

    expect(mocks.uploadPresigned).toHaveBeenCalledExactlyOnceWith(
      PREPARED.pathname,
      expect.any(File),
      expect.objectContaining({
        access: "private",
        clientPayload: PREPARED.id,
        contentType: "image/png",
        multipart: false,
      }),
    );
  });

  it("switches to multipart at the five-mebibyte boundary", async () => {
    mocks.uploadPresigned.mockResolvedValue({ pathname: PREPARED.pathname });
    const large = new File([new Uint8Array(5 * 1024 * 1024)], "big.png", {
      type: "image/png",
    });

    await uploadPreparedBlob(large, {
      ...PREPARED,
      maximumSizeInBytes: 25 * 1024 * 1024,
    });

    expect(mocks.uploadPresigned).toHaveBeenCalledWith(
      PREPARED.pathname,
      large,
      expect.objectContaining({ multipart: true }),
    );
  });

  // The vendor's own strings name its API and can carry a URL. They are kept
  // as `cause` for a developer and never become the sentence an employee reads.
  it("wraps a vendor failure without repeating its message", async () => {
    const vendor = new Error(
      "Vercel Blob: Failed to retrieve the presigned URL",
    );
    mocks.uploadPresigned.mockRejectedValue(vendor);

    const failure = await uploadPreparedBlob(pngFile(), PREPARED).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(BlobUploadError);
    expect(String(failure)).not.toContain("Vercel Blob");
    expect(failure).toMatchObject({ cause: vendor });
  });
});
