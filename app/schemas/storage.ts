import type { HandleUploadPresignedBody } from "@vercel/blob/client";
import { z } from "zod";

import { assetOriginalFilenameSchema } from "./asset";

/**
 * Input formats the in-house image processor has measured support for.
 *
 * This is the capability ceiling, not the deployment allowlist. Operators can
 * restrict the active subset through non-sensitive storage configuration, but
 * enabling a format the processor cannot validate is a code change rather than
 * an environment typo (product brief §27.3).
 */
export const storageContentTypeSchema = z.enum([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "image/tiff",
  "image/svg+xml",
]);

export type StorageContentType = z.infer<typeof storageContentTypeSchema>;

export const STORAGE_CONTENT_TYPES: readonly StorageContentType[] =
  storageContentTypeSchema.options;

/**
 * The purposes the current upload boundary can actually honor — deliberately
 * narrower than `assetPurposeSchema`: generated output is written only by the
 * generation storage boundary, never uploaded by a browser. Workflow inputs
 * deliberately use this same quarantined, untrusted processing path, but stay
 * temporary and can never enter Library review or File Search.
 */
export const uploadableAssetPurposeSchema = z.enum([
  "library_reference",
  "workflow_input",
]);

export type UploadableAssetPurpose = z.infer<
  typeof uploadableAssetPurposeSchema
>;

/**
 * What preparing an upload requires the browser to declare (§10.1): the
 * intended asset purpose and the original filename join the content type and
 * size, so the server can create the asset the upload gives bytes to before
 * any byte moves.
 */
export const prepareBlobUploadSchema = z.object({
  contentType: storageContentTypeSchema,
  size: z.int().positive(),
  purpose: uploadableAssetPurposeSchema,
  originalFilename: assetOriginalFilenameSchema,
});

export type PrepareBlobUploadInput = z.infer<typeof prepareBlobUploadSchema>;

export const blobUploadIntentIdSchema = z.uuid().brand<"BlobUploadIntentId">();

export type BlobUploadIntentId = z.infer<typeof blobUploadIntentIdSchema>;

export const uploadExpirationClaimIdSchema = z
  .uuid()
  .brand<"UploadExpirationClaimId">();

export type UploadExpirationClaimId = z.infer<
  typeof uploadExpirationClaimIdSchema
>;

export const quarantinePathnameSchema = z
  .string()
  .min(1)
  .brand<"QuarantinePathname">();

export type QuarantinePathname = z.infer<typeof quarantinePathnameSchema>;

export const derivativePathnameSchema = z
  .string()
  .min(1)
  .brand<"DerivativePathname">();

export type DerivativePathname = z.infer<typeof derivativePathnameSchema>;

export const preparedBlobUploadSchema = z.object({
  id: blobUploadIntentIdSchema,
  /** The asset row this upload feeds — the client's handle for watching §10's lifecycle. */
  assetId: z.uuid(),
  pathname: quarantinePathnameSchema,
  contentType: storageContentTypeSchema,
  maximumSizeInBytes: z.int().positive(),
  expiresAt: z.iso.datetime(),
});

export type PreparedBlobUpload = z.infer<typeof preparedBlobUploadSchema>;

const blobResultSchema = z.object({
  url: z.url(),
  downloadUrl: z.url(),
  pathname: quarantinePathnameSchema,
  contentType: z.string().min(1),
  contentDisposition: z.string(),
  etag: z.string().min(1),
});

const generatePresignedUrlEventSchema = z.object({
  type: z.literal("blob.generate-presigned-url"),
  payload: z.object({
    pathname: quarantinePathnameSchema,
    multipart: z.boolean(),
    clientPayload: z.string().nullable(),
  }),
});

const uploadCompletedEventSchema = z.object({
  type: z.literal("blob.upload-completed"),
  payload: z.object({
    blob: blobResultSchema,
    tokenPayload: z.string().nullable().optional(),
  }),
});

const handleUploadPresignedBodySchema = z.discriminatedUnion("type", [
  generatePresignedUrlEventSchema,
  uploadCompletedEventSchema,
]);

/**
 * Validate the SDK-owned webhook protocol without rebuilding its object.
 *
 * `handleUploadPresigned` verifies the callback signature over
 * `JSON.stringify(body)`. Passing Zod's reconstructed value could reorder keys
 * and invalidate a legitimate signature, so this predicate validates and then
 * lets the original parsed JSON object continue unchanged.
 */
export function isHandleUploadPresignedBody(
  value: unknown,
): value is HandleUploadPresignedBody {
  return handleUploadPresignedBodySchema.safeParse(value).success;
}
