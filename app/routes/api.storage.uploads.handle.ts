import type { Route } from "./+types/api.storage.uploads.handle";
import { waitUntil } from "@vercel/functions";
import { requireAccess } from "~/lib/auth/access-scopes.server";
import { getDatabase } from "~/lib/db/client.server";
import { logFailure } from "~/lib/observability/failure-log.server";
import { createBlobGateway } from "~/lib/storage/blob.server";
import {
  getBlobOidcCredentials,
  getBlobWebhookPublicKey,
} from "~/lib/storage/storage-env.server";
import { getStoragePolicy } from "~/lib/storage/storage-policy.server";
import { createBlobUploadIntentDao } from "~/lib/storage/upload-intent.server";
import { isHandleUploadPresignedBody } from "~/schemas/storage";

import { handleBlobUpload } from "./api.storage.uploads.handle.server";
import { dispatchImmediateAssetProcessing } from "./api.storage.uploads.handle.processing.server";

/** Both failures below are the same channel to whoever reads the log. */
const LOG_SCOPE = "storage/upload";
const PROCESSING_LOG_SCOPE = "storage/upload-processing";

// A direct literal is required: the Vercel adapter parses rather than executes
// this module when it assigns the function budget. One asset gets a 135-second
// consumer attempt, plus callback and persistence overhead.
export const config = { maxDuration: 300 };

/**
 * The one public upload endpoint has two independently authorized messages:
 * Clerk authorizes grant issuance; Vercel's Ed25519 signature authorizes the
 * completion callback inside `handleUploadPresigned`.
 */
export async function action(args: Route.ActionArgs): Promise<Response> {
  let body: unknown;
  try {
    body = await args.request.json();
  } catch {
    return failure("request body must be valid JSON", 400);
  }
  if (!isHandleUploadPresignedBody(body)) {
    return failure("invalid upload protocol message", 400);
  }

  const auth =
    body.type === "blob.generate-presigned-url"
      ? await requireAccess(args)
      : null;

  let deps: Parameters<typeof handleBlobUpload>[1];
  try {
    const database = getDatabase();
    const credentials = getBlobOidcCredentials();
    const blob = createBlobGateway(credentials);
    const policy = getStoragePolicy();
    deps = {
      auth,
      body,
      dao: createBlobUploadIntentDao(database),
      blob,
      policy,
      webhookPublicKey: getBlobWebhookPublicKey(),
      now: new Date(),
      scheduleProcessing: () => {
        // `waitUntil` and both Vercel SDKs read the same request-context
        // carrier. Build and register the task here, while the signed callback
        // still owns that context; never move this into a module-level queue.
        const processing: Promise<void> = dispatchImmediateAssetProcessing({
          database,
          blob,
          policy,
        })
          .then(() => undefined)
          .catch((error: unknown) => {
            logFailure({
              scope: PROCESSING_LOG_SCOPE,
              summary: "immediate dispatch failed",
              error,
            });
          });
        try {
          waitUntil(processing);
        } catch (error: unknown) {
          logFailure({
            scope: PROCESSING_LOG_SCOPE,
            summary: "background registration failed",
            error,
          });
        }
      },
    };
  } catch (error: unknown) {
    logFailure({ scope: LOG_SCOPE, summary: "configuration failed", error });
    return failure("upload service is unavailable", 500);
  }

  try {
    return await handleBlobUpload(args.request, deps);
  } catch (error: unknown) {
    logFailure({
      scope: LOG_SCOPE,
      summary: "protocol request failed",
      error,
    });
    // A callback failure must stay retryable. Grant rejections are client
    // errors because the caller can prepare a fresh server-created intent.
    return failure(
      "upload request failed",
      body.type === "blob.upload-completed" ? 500 : 400,
    );
  }
}

function failure(error: string, status: number): Response {
  return Response.json(
    { success: false, error },
    {
      status,
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
