import type { Route } from "./+types/api.storage.uploads.prepare";
import { requireAccessAuth } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { privateNoStoreHeaders } from "~/lib/routing/server-timing.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";
import { createBlobUploadIntentDao } from "~/lib/storage/upload-intent.server";

import { handlePrepareBlobUpload } from "./api.storage.uploads.prepare.server";

export function headers({
  loaderHeaders,
}: Route.HeadersArgs): Record<string, string> {
  return privateNoStoreHeaders(loaderHeaders);
}

/** Create the asset a declared upload will feed, and reserve its pathname. */
export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<Response> {
  return handlePrepareBlobUpload(request, {
    auth: requireAccessAuth(context),
    dao: createBlobUploadIntentDao(getDatabase()),
    policy: getStoragePolicy(),
    now: new Date(),
  });
}
