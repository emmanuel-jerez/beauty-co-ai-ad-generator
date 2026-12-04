import React from "react";

import { formatByteSize } from "~/lib/format/byte-size";
import { BlobUploadError } from "~/lib/storage/upload-errors";
import { uploadPrivateAsset } from "~/lib/storage/upload.client";
import {
  storageContentTypeSchema,
  type UploadableAssetPurpose,
} from "~/schemas/storage";

import type { AssetUpload, AssetUploadPolicy } from "../AssetUploader.types";
import { formatAcceptedTypes } from "../upload-policy-copy";

export interface AssetUploadQueue {
  readonly uploads: readonly AssetUpload[];
  /** Queue a browser file selection and start sending what the policy admits. */
  start(files: readonly File[]): void;
  /** Drop every row that is no longer transferring. */
  clearSettled(): void;
}

export interface UseAssetUploadQueueInput {
  readonly policy: AssetUploadPolicy;
  readonly purpose: UploadableAssetPurpose;
  readonly onUploadSettled: (assetId?: string) => void;
}

/**
 * The browser half of an upload, as state a panel can render.
 *
 * It owns no transport of its own: `uploadPrivateAsset` is the storage seam that
 * declares the purpose, receives the server-created pathname, and performs the
 * presigned direct upload. What this adds is the part a person sees — which
 * files were refused before anything moved, which are in flight, and what to
 * read when one fails.
 */
export function useAssetUploadQueue({
  policy,
  purpose,
  onUploadSettled,
}: UseAssetUploadQueueInput): AssetUploadQueue {
  const [uploads, setUploads] = React.useState<readonly AssetUpload[]>([]);
  // A counter rather than a random identifier: these ids only have to be unique
  // within one panel's lifetime, and a deterministic one is readable in a test.
  const nextRowId = React.useRef(0);

  const start = React.useCallback(
    (files: readonly File[]): void => {
      function settle(
        id: string,
        settled: Pick<AssetUpload, "phase" | "error">,
      ): void {
        setUploads((current: readonly AssetUpload[]) =>
          current.map((upload: AssetUpload) =>
            upload.id === id ? { ...upload, ...settled } : upload,
          ),
        );
      }

      async function send(id: string, file: File): Promise<void> {
        try {
          const uploaded = await uploadPrivateAsset(file, purpose);
          settle(id, { phase: "uploaded", error: null });
          onUploadSettled(uploaded.prepared.assetId);
        } catch (error: unknown) {
          settle(id, { phase: "failed", error: transferFailureMessage(error) });
          onUploadSettled();
        }
        // Either way the server may know something new: a completed transfer
        // becomes a quarantined asset once Vercel's signed callback lands, and
        // a failed one may have left an intent that expiry will reject.
      }

      const queued: AssetUpload[] = [];
      const accepted: Array<{ readonly id: string; readonly file: File }> = [];
      for (const file of files) {
        nextRowId.current += 1;
        const id = `upload-${String(nextRowId.current)}`;
        const refusal: string | null = policyRefusal(file, policy);
        queued.push({
          id,
          filename: file.name,
          sizeInBytes: file.size,
          phase: refusal === null ? "uploading" : "failed",
          error: refusal,
        });
        if (refusal === null) accepted.push({ id, file });
      }
      if (queued.length === 0) return;

      setUploads((current: readonly AssetUpload[]) => [...queued, ...current]);
      for (const { id, file } of accepted) {
        void send(id, file);
      }
    },
    [policy, purpose, onUploadSettled],
  );

  const clearSettled = React.useCallback((): void => {
    setUploads((current: readonly AssetUpload[]) =>
      current.filter((upload: AssetUpload) => upload.phase === "uploading"),
    );
  }, []);

  return { uploads, start, clearSettled };
}

/**
 * Why this file will not be sent, or `null` when it will.
 *
 * Every check here is repeated by the server, and that is the point: the prepare
 * route is the enforcement, and this exists so an employee reads which format is
 * accepted instead of a rejected request. Nothing is admitted here that the
 * server would refuse.
 */
export function policyRefusal(
  file: File,
  policy: AssetUploadPolicy,
): string | null {
  const contentType = storageContentTypeSchema.safeParse(file.type);
  if (
    !contentType.success ||
    !policy.allowedContentTypes.includes(contentType.data)
  ) {
    const described: string =
      file.type === "" ? "a file of an unrecognized type" : file.type;
    return `This workspace does not accept ${described}. Accepted formats are ${formatAcceptedTypes(policy.allowedContentTypes)}.`;
  }
  if (file.size <= 0) {
    return "This file is empty, so there is nothing to upload.";
  }
  if (file.size > policy.maximumSizeInBytes) {
    return `This file is ${formatByteSize(file.size)}, over the ${formatByteSize(policy.maximumSizeInBytes)} limit.`;
  }
  return null;
}

/**
 * What to show when the transfer itself failed.
 *
 * Only a `BlobUploadError` is shown as it is, because that is the one type
 * whose message this repository wrote for the person reading it. Everything
 * else — a vendor string, a `TypeError`, a thrown non-error — gets this
 * sentence, which is less specific and true.
 */
function transferFailureMessage(error: unknown): string {
  if (error instanceof BlobUploadError && error.message.trim() !== "") {
    return error.message;
  }
  return "The upload did not complete. Try again.";
}
