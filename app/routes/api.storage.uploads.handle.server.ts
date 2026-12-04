import {
  handleUploadPresigned,
  type HandleUploadPresignedBody,
} from "@vercel/blob/client";
import * as Redacted from "effect/Redacted";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { BlobUploadIntent } from "~/lib/db/db.types";
import {
  blobUploadIntentIdSchema,
  quarantinePathnameSchema,
} from "~/schemas/storage";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type {
  BlobGateway,
  BlobUploadIntentDao,
} from "~/lib/storage/storage.types";

export interface HandleBlobUploadDeps {
  readonly auth: AccessAuthContext | null;
  readonly body: HandleUploadPresignedBody;
  readonly dao: BlobUploadIntentDao;
  readonly blob: BlobGateway;
  readonly policy: StoragePolicy;
  readonly webhookPublicKey: Redacted.Redacted<string>;
  readonly now: Date;
  /** Start processing only after upload completion and its outbox event commit. */
  readonly scheduleProcessing: () => void;
}

/**
 * Adapt the vendor protocol without trusting its browser-supplied pathname.
 *
 * The SDK response intentionally is not wrapped in the repository's usual
 * `{ success, data }` envelope: `uploadPresigned` consumes this protocol
 * directly. Every error response produced by the route still uses the normal
 * envelope and carries no storage detail.
 */
export async function handleBlobUpload(
  request: Request,
  deps: HandleBlobUploadDeps,
): Promise<Response> {
  const result = await handleUploadPresigned({
    request,
    body: deps.body,
    // Unwrapped here, at the signature check that needs the key bytes. It is a
    // public key, so this is not a secret leaving a boundary; it is the storage
    // boundary's rule that a credential is only ever a string where it is used.
    webhookPublicKey: Redacted.value(deps.webhookPublicKey),
    getSignedToken: async (pathname, clientPayload) => {
      if (deps.auth === null) {
        throw new Error("Upload authorization requires a verified session.");
      }
      const intentId = blobUploadIntentIdSchema.safeParse(clientPayload);
      if (!intentId.success) {
        throw new Error("Upload request has no valid server-created intent.");
      }
      const quarantinePathname = quarantinePathnameSchema.safeParse(pathname);
      if (!quarantinePathname.success) {
        throw new Error("Upload request has no valid server-created pathname.");
      }

      const input = {
        id: intentId.data,
        actorUserId: deps.auth.userId,
        pathname: quarantinePathname.data,
        now: deps.now,
      };
      const intent: BlobUploadIntent | null =
        await deps.dao.findSignable(input);
      if (intent === null) {
        throw new Error(
          "Upload request does not match an active server-created intent.",
        );
      }

      const token = await deps.blob.issueUploadToken({
        pathname: intent.pathname,
        contentType: intent.contentType,
        maximumSizeInBytes: intent.maximumSizeInBytes,
        validUntil: intent.expiresAt.getTime(),
      });
      if (!(await deps.dao.markAuthorized(input))) {
        // The token was never returned to the browser, so the raced expiry is
        // harmless. Failing here is what keeps it that way.
        throw new Error(
          "Upload intent expired while authorization was issued.",
        );
      }

      return {
        token,
        urlOptions: {
          validUntil: intent.expiresAt.getTime(),
          allowedContentTypes: [intent.contentType],
          maximumSizeInBytes: intent.maximumSizeInBytes,
          allowOverwrite: false,
          addRandomSuffix: false,
          tokenPayload: intent.id,
        },
      };
    },
    onUploadCompleted: async ({ blob, tokenPayload }) => {
      const intentId = blobUploadIntentIdSchema.safeParse(tokenPayload);
      if (!intentId.success) {
        throw new Error("Upload callback has no valid intent identifier.");
      }
      const quarantinePathname = quarantinePathnameSchema.safeParse(
        blob.pathname,
      );
      if (!quarantinePathname.success) {
        throw new Error(
          "Upload callback has no valid server-created pathname.",
        );
      }

      const stored = await deps.blob.head(blob.pathname);
      if (
        stored.pathname !== blob.pathname ||
        stored.etag !== blob.etag ||
        stored.contentType !== blob.contentType
      ) {
        throw new Error(
          "Upload callback metadata does not match the stored private object.",
        );
      }

      await deps.dao.completeUpload({
        id: intentId.data,
        pathname: quarantinePathname.data,
        blob: stored,
        now: deps.now,
        quarantineExpiresAt: new Date(
          deps.now.getTime() + deps.policy.quarantineTtlMs,
        ),
      });
      deps.scheduleProcessing();
    },
  });

  return Response.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
