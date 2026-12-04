import type { PutBlobResult } from "@vercel/blob";
import { uploadPresigned } from "@vercel/blob/client";

import { BlobUploadError } from "./upload-errors";
import {
  prepareBlobUploadSchema,
  preparedBlobUploadSchema,
  storageContentTypeSchema,
  type PreparedBlobUpload,
  type UploadableAssetPurpose,
} from "~/schemas/storage";

const PREPARE_UPLOAD_URL = "/api/storage/uploads/prepare";
const HANDLE_UPLOAD_URL = "/api/storage/uploads/handle";

/**
 * The browser half of the storage boundary, ready for the upload UI to call.
 * It never invents a pathname: preparation returns the server-created value,
 * and the signing route binds that value back to the same verified user. The
 * caller declares why the file is being uploaded (§10.1); the server creates
 * the asset that purpose describes before any byte moves.
 */
export async function uploadPrivateBlob(
  file: File,
  purpose: UploadableAssetPurpose,
): Promise<PutBlobResult> {
  return (await uploadPrivateAsset(file, purpose)).blob;
}

/** Upload and retain the server-created asset identity for workflow binding. */
export async function uploadPrivateAsset(
  file: File,
  purpose: UploadableAssetPurpose,
): Promise<{
  readonly blob: PutBlobResult;
  readonly prepared: PreparedBlobUpload;
}> {
  const contentType = storageContentTypeSchema.safeParse(file.type);
  if (!contentType.success) {
    throw new BlobUploadError("This file type is not supported for upload.");
  }
  const input = prepareBlobUploadSchema.safeParse({
    contentType: contentType.data,
    size: file.size,
    purpose,
    originalFilename: file.name,
  });
  if (!input.success) {
    throw new BlobUploadError("This file cannot be prepared for upload.");
  }

  const response: Response = await fetch(PREPARE_UPLOAD_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input.data),
  });
  const body: unknown = await response.json();
  const prepared =
    typeof body === "object" &&
    body !== null &&
    "success" in body &&
    body.success === true &&
    "data" in body
      ? preparedBlobUploadSchema.safeParse(body.data)
      : null;
  if (!response.ok || prepared === null || !prepared.success) {
    throw new BlobUploadError("The upload could not be prepared.");
  }

  return {
    blob: await uploadPreparedBlob(file, prepared.data),
    prepared: prepared.data,
  };
}

export async function uploadPreparedBlob(
  file: File,
  prepared: PreparedBlobUpload,
): Promise<PutBlobResult> {
  if (
    file.type !== prepared.contentType ||
    file.size > prepared.maximumSizeInBytes
  ) {
    throw new BlobUploadError(
      "The selected file does not match its upload intent.",
    );
  }

  try {
    return await uploadPresigned(prepared.pathname, file, {
      access: "private",
      handleUploadUrl: HANDLE_UPLOAD_URL,
      clientPayload: prepared.id,
      contentType: prepared.contentType,
      multipart: file.size >= 5 * 1024 * 1024,
    });
  } catch (error: unknown) {
    // Everything from here down is the vendor's: a refused signing handshake, a
    // rejected PUT, a dropped connection. The SDK reports them as its own
    // strings, which name its API and sometimes a URL, so the uploader gets a
    // sentence about their file and the original travels as `cause`.
    throw new BlobUploadError(
      "The upload did not reach storage. Nothing was kept, so it is safe to try again.",
      { cause: error },
    );
  }
}
