import type { StorageContentType } from "~/schemas/storage";

import type { AssetUploadPolicy } from "./AssetUploader.types";

/**
 * What each admitted content type is called in a sentence a person reads.
 *
 * Exhaustive by construction: `satisfies` makes a format added to the shared
 * schema a type error here rather than a MIME type shown to an employee.
 */
const CONTENT_TYPE_LABELS = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/avif": "AVIF",
  "image/gif": "GIF",
  "image/tiff": "TIFF",
  "image/svg+xml": "SVG",
} as const satisfies Record<StorageContentType, string>;

export function contentTypeLabel(contentType: StorageContentType): string {
  return CONTENT_TYPE_LABELS[contentType];
}

/** The formats this deployment admits, as `JPEG, PNG and WebP`. */
export function formatAcceptedTypes(
  contentTypes: readonly StorageContentType[],
): string {
  const labels: string[] = contentTypes.map(contentTypeLabel);
  const last: string | undefined = labels.pop();
  if (last === undefined) return "";
  return labels.length === 0 ? last : `${labels.join(", ")} and ${last}`;
}

/**
 * The `accept` attribute for the file input.
 *
 * A hint to the picker, never a control: the browser lets anyone choose "all
 * files", which is exactly why the same list is checked again below and a third
 * time by the server.
 */
export function acceptAttribute(policy: AssetUploadPolicy): string {
  return policy.allowedContentTypes.join(",");
}
