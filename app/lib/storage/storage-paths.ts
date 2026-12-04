import type {
  AssetDerivativeContentType,
  AssetDerivativeKind,
} from "~/schemas/asset";
import {
  derivativePathnameSchema,
  quarantinePathnameSchema,
  type DerivativePathname,
  type QuarantinePathname,
  type StorageContentType,
} from "~/schemas/storage";
import {
  generatedOutputPathnameSchema,
  type GeneratedOutputPathname,
  type GenerationOutputFileContentType,
  type GenerationOutputFileId,
  type GenerationOutputId,
  type GenerationWorkflowId,
} from "~/schemas/generation";

/** The stable top-level layout every storage phase shares (product brief §14). */
export const STORAGE_PREFIXES = {
  quarantine: "quarantine",
  library: "library",
  generated: "generated",
  previews: "previews",
  exports: "exports",
} as const;

function extensionForContentType(contentType: StorageContentType): string {
  switch (contentType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/avif":
      return "avif";
    case "image/gif":
      return "gif";
    case "image/tiff":
      return "tiff";
    case "image/svg+xml":
      return "svg";
  }
}

/**
 * The one Phase 1 pathname constructor. The browser receives its result but
 * never supplies any of its segments: the caller generates `assetId` on the
 * server and the content type has already passed the shared schema.
 */
export function quarantinePathname(
  assetId: string,
  contentType: StorageContentType,
): QuarantinePathname {
  return quarantinePathnameSchema.parse(
    `${STORAGE_PREFIXES.quarantine}/${assetId}/original.${extensionForContentType(contentType)}`,
  );
}

/**
 * The extension a derivative's pathname must carry for its content type.
 *
 * Postgres checks the two independently — `asset_derivatives_content_type_check`
 * admits the three safe rasters and `asset_derivatives_pathname_check` admits
 * the three extensions — so a mismatched pair (`preview.jpg` declared
 * `image/webp`) is representable in the schema. Tying them together here is
 * this repository's answer to that: every derivative pathname in the product is
 * built from its content type by this function, so the pair cannot disagree
 * without a code change. Recorded as a deferred follow-up on the Phase 2 plan
 * (DISC-7a), which named the writer of both fields as its owner.
 */
const DERIVATIVE_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const satisfies Record<AssetDerivativeContentType, string>;

/**
 * Where one safe raster lives (product brief §14).
 *
 * Server-generated like every other pathname (invariant 7); the shape is the
 * one `asset_derivatives_pathname_check` pins in Postgres.
 */
export function derivativePathname(
  assetId: string,
  kind: AssetDerivativeKind,
  contentType: AssetDerivativeContentType,
): DerivativePathname {
  return derivativePathnameSchema.parse(
    `${STORAGE_PREFIXES.previews}/${assetId}/${kind}.${DERIVATIVE_EXTENSIONS[contentType]}`,
  );
}

const GENERATED_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const satisfies Record<GenerationOutputFileContentType, string>;

/** Exact immutable location for one safe generated raster. */
export function generatedOutputPathname(input: {
  readonly workflowId: GenerationWorkflowId;
  readonly outputId: GenerationOutputId;
  readonly fileId: GenerationOutputFileId;
  readonly contentType: GenerationOutputFileContentType;
}): GeneratedOutputPathname {
  return generatedOutputPathnameSchema.parse(
    `${STORAGE_PREFIXES.generated}/${input.workflowId}/${input.outputId}/${input.fileId}.${GENERATED_EXTENSIONS[input.contentType]}`,
  );
}
