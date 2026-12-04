import { z } from "zod";

import {
  assetDerivativeKindSchema,
  sha256ChecksumSchema,
  type AssetDerivativeKind,
} from "./asset";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). This one describes the single line of JSON the processing
// sandbox prints on stdout after it has looked at an untrusted file.
//
// It is the narrowest place in the system where a schema is load-bearing for
// security rather than for correctness. Everything on the other side of it read
// bytes nobody vouched for, so the report is treated exactly like a request
// body: parsed, never trusted, and unable to contribute free text to anything
// this application stores or logs.

/**
 * The image formats the sandbox may report, as sharp names them.
 *
 * Kept separate from `storageContentTypeSchema` on purpose: that enum is what an
 * uploader is allowed to *declare*, and this one is what the decoder actually
 * *found*. Comparing the two is §10.7's real validation step — a file uploaded
 * as `image/png` that decodes as SVG is a rejection, not a preview.
 *
 * `heif` is here beside `avif` because AVIF is carried in a HEIF container and
 * some libvips builds report the container rather than the codec.
 */
export const sandboxImageFormatSchema = z.enum([
  "jpeg",
  "png",
  "webp",
  "avif",
  "heif",
  "gif",
  "tiff",
  "svg",
]);

export type SandboxImageFormat = z.infer<typeof sandboxImageFormatSchema>;

/**
 * Why the sandbox could not turn a file into safe rasters.
 *
 * An enumeration rather than a message, and that is the point. The alternative
 * — letting the decoder's own error text out of the sandbox — would let the
 * contents of an untrusted file choose what this application writes into a
 * database column, a log line, and eventually a page. Each code below maps to
 * one sentence written in this repository (`assetRejectionReason`), so the file
 * can influence *which* sentence is recorded and nothing about its text.
 *
 * - `empty` — the quarantined object has no bytes to decode.
 * - `decode` — libvips refused the file: truncated, corrupt, or not an image.
 * - `dimensions` — it decoded but reported no usable pixel dimensions.
 * - `encode` — it decoded but a safe raster could not be produced from it.
 */
export const sandboxFailureCodeSchema = z.enum([
  "empty",
  "decode",
  "dimensions",
  "encode",
]);

export type SandboxFailureCode = z.infer<typeof sandboxFailureCodeSchema>;

const positiveInt = z.int().positive();

/**
 * One safe raster the sandbox produced, described but not carried.
 *
 * Deliberately carries no path. The bytes come back over the control plane from
 * a location the application computes from `kind`, so a report cannot name the
 * file that gets read — and the storage pathname it eventually lands on is
 * server-generated either way (invariant 7).
 */
export const sandboxDerivativeReportSchema = z.object({
  kind: assetDerivativeKindSchema,
  pixelWidth: positiveInt,
  pixelHeight: positiveInt,
  sizeInBytes: positiveInt,
  checksumSha256: sha256ChecksumSchema,
});

export type SandboxDerivativeReport = z.infer<
  typeof sandboxDerivativeReportSchema
>;

/**
 * What the sandbox says about the bytes it was handed, whatever it made of them.
 *
 * Reported on both outcomes on purpose. Comparing this checksum against the
 * bytes the application sent is the only way to tell a file that is genuinely
 * unreadable from one that arrived short — and those two need opposite answers,
 * because the first is a permanent rejection its uploader reads and the second
 * is worth another attempt. A rejection carrying no checksum would make the
 * distinction unavailable exactly where it matters most.
 *
 * `sizeInBytes` allows zero here, because "no bytes at all" is one of the
 * rejections.
 */
const sandboxInputReportSchema = z.object({
  /**
   * The checksum of record when the file is processed: SHA-256 over the bytes
   * the sandbox read (product brief §14, decision D-8). Never a Blob ETag.
   */
  checksumSha256: sha256ChecksumSchema,
  sizeInBytes: z.int().nonnegative(),
});

const sandboxProcessedReportSchema = sandboxInputReportSchema.extend({
  outcome: z.literal("processed"),
  /** What the decoder found the file actually is. */
  format: sandboxImageFormatSchema,
  /** Original dimensions, with EXIF orientation already accounted for. */
  pixelWidth: positiveInt,
  pixelHeight: positiveInt,
  /** A processed file has bytes by definition. */
  sizeInBytes: positiveInt,
  derivatives: z.array(sandboxDerivativeReportSchema).min(1),
});

const sandboxRejectedReportSchema = sandboxInputReportSchema.extend({
  outcome: z.literal("rejected"),
  failure: sandboxFailureCodeSchema,
});

export const sandboxProcessingReportSchema = z.discriminatedUnion("outcome", [
  sandboxProcessedReportSchema,
  sandboxRejectedReportSchema,
]);

export type SandboxProcessingReport = z.infer<
  typeof sandboxProcessingReportSchema
>;

export type SandboxProcessedReport = z.infer<
  typeof sandboxProcessedReportSchema
>;

/**
 * Every reason this pipeline is willing to write into
 * `assets.processing_rejection_reason`.
 *
 * A rejection reason is read by the person who uploaded the file and kept for
 * as long as the row lives, so the vocabulary is fixed here rather than composed
 * at the failure site. Two of these are decided by the application rather than
 * the sandbox: a declared type that does not match what decoded, and a file the
 * deployment's allowlist no longer admits.
 *
 * `formatNotAllowed` is worded for the check that actually uses it today, which
 * happens before any decoding: the declared type is compared against the
 * deployment's current allowlist while the file is still in quarantine. It reads
 * true for the decode-time case as well, which is where a deferred follow-up
 * wants to use it.
 */
export const ASSET_REJECTION_REASONS = {
  empty: "The uploaded file was empty, so there was nothing to process.",
  decode:
    "The file could not be read as an image. It may be corrupt, truncated, or not really the format it was uploaded as.",
  dimensions:
    "The file decoded but reported no usable image dimensions, so no preview could be made from it.",
  encode:
    "The image could not be re-encoded into a safe preview format, so it cannot be shown in the Library.",
  contentTypeMismatch:
    "The file's contents do not match the format it was uploaded as, so it was not processed.",
  formatNotAllowed:
    "The file's format is not one this workspace accepts for reference material.",
} as const;

export type AssetRejectionReasonKey = keyof typeof ASSET_REJECTION_REASONS;

export function assetRejectionReason(key: AssetRejectionReasonKey): string {
  return ASSET_REJECTION_REASONS[key];
}

/** The derivative kinds every `ready` asset must have, in write order. */
export const REQUIRED_DERIVATIVE_KINDS: readonly AssetDerivativeKind[] = [
  "preview",
  "thumbnail",
];
