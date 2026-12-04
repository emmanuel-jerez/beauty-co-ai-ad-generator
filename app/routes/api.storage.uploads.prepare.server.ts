import type { AccessAuthContext } from "~/lib/auth/auth.types";
import {
  prepareBlobUploadSchema,
  type PreparedBlobUpload,
} from "~/schemas/storage";

import { STORAGE_UPLOAD_AUTHORIZATION_TTL_MS } from "~/lib/storage/storage-policy";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type {
  BlobUploadIntentDao,
  PreparedUploadIntent,
} from "~/lib/storage/storage.types";

import type { PrepareBlobUploadResponse } from "./api.storage.uploads.prepare.types";

export interface PrepareBlobUploadDeps {
  readonly auth: AccessAuthContext;
  readonly dao: BlobUploadIntentDao;
  readonly policy: StoragePolicy;
  readonly now: Date;
}

export async function handlePrepareBlobUpload(
  request: Request,
  deps: PrepareBlobUploadDeps,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      { success: false, error: "request body must be valid JSON" },
      400,
    );
  }

  const parsed = prepareBlobUploadSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      {
        success: false,
        error:
          "a declared purpose, original filename, content type, and positive file size are required",
      },
      400,
    );
  }
  if (!deps.policy.allowedContentTypes.includes(parsed.data.contentType)) {
    return jsonResponse(
      { success: false, error: "content type is not allowed" },
      400,
    );
  }
  if (parsed.data.size > deps.policy.maximumUploadSizeInBytes) {
    return jsonResponse(
      { success: false, error: "file exceeds the configured upload limit" },
      413,
    );
  }

  const { intent, asset }: PreparedUploadIntent = await deps.dao.create({
    actorUserId: deps.auth.userId,
    purpose: parsed.data.purpose,
    originalFilename: parsed.data.originalFilename,
    contentType: parsed.data.contentType,
    maximumSizeInBytes: parsed.data.size,
    expiresAt: new Date(
      deps.now.getTime() + STORAGE_UPLOAD_AUTHORIZATION_TTL_MS,
    ),
  });
  const prepared: PreparedBlobUpload = {
    id: intent.id,
    assetId: asset.id,
    pathname: intent.pathname,
    contentType: parsed.data.contentType,
    maximumSizeInBytes: intent.maximumSizeInBytes,
    expiresAt: intent.expiresAt.toISOString(),
  };
  return jsonResponse({ success: true, data: prepared }, 201);
}

function jsonResponse(
  body: PrepareBlobUploadResponse,
  status: number,
): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
