import type {
  AssetDerivativeContentType,
  AssetDerivativeKind,
} from "~/schemas/asset";
import type { SandboxImageFormat } from "~/schemas/asset-processing";
import type { StorageContentType } from "~/schemas/storage";

/**
 * Every number and name the processing pipeline argues about, in one place.
 *
 * Pure, for the same reason `dispatch-policy.ts` is pure: each value below is a
 * judgement call about time, money, or memory, and a judgement call is much
 * easier to review — and to change — as a named constant with its reasoning
 * attached than as a literal buried in an orchestration path. Nothing here
 * knows what a sandbox, a database, or a Blob store is.
 */

/**
 * The managed image the tier decision (D-8) settled on: Node 24 with pnpm
 * already present, which is what keeps `npm` out of this repository's tooling
 * even inside a sandbox.
 */
export const SANDBOX_IMAGE = "vercel/sandbox/node:24";

/** The sandbox's default working directory; every path below is relative to it. */
export const SANDBOX_WORKDIR = "/vercel/sandbox";

/**
 * Every path the control plane and the decoder agree on, absolute.
 *
 * Absolute rather than relative because the two sides resolve relative paths
 * against different things — the SDK against the sandbox's default directory, a
 * spawned process against whatever its working directory turns out to be — and a
 * silent disagreement there reads as a missing file rather than as a mistake.
 * `.cjs` so no manifest field decides the script's module kind.
 */
export const SANDBOX_MANIFEST_PATH = `${SANDBOX_WORKDIR}/package.json`;
export const SANDBOX_SCRIPT_PATH = `${SANDBOX_WORKDIR}/process.cjs`;
/**
 * Flat, in the working directory the sandbox already has. The SDK's file write
 * does not promise to create parent directories, and a missing one would read
 * as a missing file rather than as a mistake. The output directory can be
 * nested because the decoder creates it itself.
 */
export const SANDBOX_INPUT_PATH = `${SANDBOX_WORKDIR}/original.input`;
export const SANDBOX_OUTPUT_DIR = `${SANDBOX_WORKDIR}/output`;

/**
 * The exact decoder version the sandbox installs.
 *
 * Pinned for the same reason every dependency in `package.json` is pinned: this
 * is the code that touches untrusted bytes, so which release runs is a reviewed
 * decision rather than whatever the registry serves that minute. `sharp@0.35.3`
 * was published 2026-07-01 and is well past the 14-day high-risk gate in
 * `docs/dependency-policy.md`.
 */
export const SANDBOX_SHARP_VERSION = "0.35.3";

/**
 * What the sandbox may reach while it installs the decoder, and nothing more.
 *
 * The install has to happen before the file arrives, because a `deny-all`
 * sandbox cannot reach a registry — so this window exists, and the question is
 * only how wide it is. The spike proved the install works with the network fully
 * open; this narrows it to the registry that serves the pinned package and its
 * platform binaries. Nothing untrusted is in the sandbox yet when this policy is
 * in force, and `deny-all` is applied before anything untrusted enters
 * (§10.6). If a future registry mirror or proxy breaks the install, the symptom
 * is a failed install classified as transient infrastructure — never a rejected
 * asset — and the fix is this list.
 */
export const SANDBOX_INSTALL_NETWORK_POLICY = {
  allow: ["registry.npmjs.org", "*.npmjs.org"],
} as const;

/**
 * How long the platform will let one sandbox live.
 *
 * Deliberately longer than {@link ASSET_PROCESSING_TIMEOUT_MS}: the in-process
 * bound is meant to be the one that fires, so a slow run is interrupted by this
 * application — which runs its cleanup — rather than by the platform, which
 * cannot. Platform expiry stays the backstop for the case no in-process
 * finalizer can cover, an abrupt kill of the invocation itself.
 */
export const SANDBOX_TIMEOUT_MS = 180_000;

/**
 * vCPUs for one processing sandbox, and therefore 2048 MB of memory each.
 *
 * Two, because libvips parallelises across cores and because 4096 MB comfortably
 * holds a decode at {@link SHARP_MAX_INPUT_PIXELS} — a 50-megapixel RGBA surface
 * is roughly 200 MB, and libvips needs several times that in working space.
 */
export const SANDBOX_VCPUS = 2;

/**
 * The largest image the decoder will attempt.
 *
 * A decompression bomb is a small file that claims enormous dimensions, so the
 * limit has to be on pixels rather than on bytes — the upload size allowlist
 * cannot see it. Fifty megapixels is far above any reference photograph and far
 * below what would exhaust the sandbox.
 */
export const SHARP_MAX_INPUT_PIXELS = 50_000_000;

/**
 * Narrower guards on the two commands the sandbox runs.
 *
 * The per-asset deadline below is the bound that actually protects the
 * invocation; these two exist so a single hung command is killed where it hangs,
 * with SIGKILL and an identifiable operation, instead of surfacing as "the whole
 * asset timed out" a minute later. They sum to exactly the deadline, so a run
 * that is merely slow at both steps is still reported as a deadline rather than
 * as a slow install — the guards catch a hang, not slowness.
 */
export const SANDBOX_INSTALL_TIMEOUT_MS = 75_000;
export const SANDBOX_DECODE_TIMEOUT_MS = 45_000;

/**
 * The largest report this application will attempt to parse.
 *
 * A decoder that printed anything else — a stack trace, a progress log, a file
 * it decided to echo — is not one this pipeline understands, and finding that
 * out by handing megabytes to `JSON.parse` is the wrong way to find it out. Sixteen
 * kilobytes is far more than two derivative descriptions need.
 */
export const SANDBOX_REPORT_MAX_BYTES = 16 * 1024;

/**
 * How long one asset gets, end to end, inside one invocation.
 *
 * Two minutes covers a cold sandbox, the pinned decoder install, the transfer of
 * a 25 MB original in each direction, and the derivation itself, with room to
 * spare. When it expires the Effect program is interrupted, which is exactly the
 * path that runs the sandbox's scoped release — so an asset that overruns costs
 * one outbox attempt and leaves nothing behind.
 */
export const ASSET_PROCESSING_TIMEOUT_MS = 120_000;

/** One dispatch attempt may outlive the asset deadline only long enough to persist it. */
export const ASSET_PROCESSING_CONSUMER_ATTEMPT_TIMEOUT_MS = 135_000;

/** A retry starts another Sandbox, so the durable outbox decides when to pay for it. */
export const ASSET_PROCESSING_IN_PROCESS_CONSUMER_RETRIES = 0;

/**
 * How many outbox events one scheduled sweep claims while a sandbox run is one
 * of the things it might have to do.
 *
 * This is the whole reason the dispatch route's budget and this number are read
 * together. Two assets at {@link ASSET_PROCESSING_TIMEOUT_MS} each fit inside
 * the route's 300-second budget with the reconciliation query and a margin;
 * three would not. The cost is recovery throughput — the sweep runs every
 * fifteen minutes and tops out at eight assets an hour. Normal upload
 * completion now nudges one event immediately; this batch remains the durable
 * fallback for an interrupted background continuation or a backlog that
 * exceeded the immediate lane.
 */
export const ASSET_PROCESSING_BATCH_SIZE = 2;

/**
 * One immediate retry of a Blob operation, inside this invocation.
 *
 * The persisted outbox attempt remains the durable retry; this only covers the
 * single dropped connection that would otherwise cost an asset fifteen minutes.
 * The sandbox steps deliberately get none: starting a second sandbox is the
 * expensive thing this pipeline does, and the outbox is the right place to
 * decide to pay for it again.
 */
export const DEFAULT_IN_PROCESS_PROVIDER_RETRIES = 1;

/**
 * How long one Blob operation may run before processing stops waiting.
 *
 * The retry above is what a *failed* call gets. This is for the call that never
 * fails and never finishes, which is a different problem and needs a different
 * answer: the Blob SDK retries an unavailable store up to ten times with
 * doubling backoff internally, well over a quarter of an hour, so a store
 * having a bad afternoon would otherwise sit inside
 * {@link ASSET_PROCESSING_TIMEOUT_MS} until the per-asset deadline killed the
 * whole attempt and reported it as a sandbox one.
 *
 * Thirty seconds, because the largest thing that crosses this seam is the
 * original — 25 MB under the current upload ceiling — and it has to survive a
 * slow link without being cut off. It bounds the two operations that bracket
 * the sandbox rather than anything inside it: the original is read before a
 * sandbox exists and the derivatives are written after it is released, so
 * neither is covered by the install and decode guards, which together already
 * account for the whole per-asset deadline.
 */
export const PROVIDER_ATTEMPT_TIMEOUT_MS = 30_000;

/**
 * How many derivative objects are written to the Blob store at once.
 *
 * One. A higher bound is allowed only once someone has documented safe provider
 * limits for it, and nothing here needs it: two objects of a few hundred
 * kilobytes each are not what makes this pipeline slow.
 */
export const DERIVATIVE_WRITE_CONCURRENCY = 1;

/** Everything the sandbox needs to know to produce one safe raster. */
export interface DerivativeSpec {
  readonly kind: AssetDerivativeKind;
  readonly contentType: AssetDerivativeContentType;
  /** The longest edge the rendition may have; smaller originals are not enlarged. */
  readonly maxEdgePixels: number;
  readonly quality: number;
}

/**
 * The renditions every `ready` asset carries (product brief §10.7–10.8, §14).
 *
 * WebP for both, because it is one of the three formats §14 lets the UI render
 * and the smallest of them at equal quality — the Library is a grid of these.
 * The originals they come from may be anything the upload allowlist admits,
 * SVG included; nothing about the input's format survives into the output,
 * which is what makes serving one safe (invariant 8).
 */
export const DERIVATIVE_SPECS: readonly DerivativeSpec[] = [
  {
    kind: "preview",
    contentType: "image/webp",
    maxEdgePixels: 1600,
    quality: 80,
  },
  {
    kind: "thumbnail",
    contentType: "image/webp",
    maxEdgePixels: 400,
    quality: 70,
  },
];

/**
 * What each declared upload type must actually decode as.
 *
 * The comparison this table exists for is §10.7's real validation: the browser
 * declared a type at prepare time, the decoder reports what the bytes are, and a
 * disagreement is a rejection. Without it, "the UI only renders safe rasters"
 * would rest on a header the uploader chose.
 *
 * AVIF maps to two names because AVIF is carried in a HEIF container and some
 * libvips builds report the container.
 */
const EXPECTED_FORMATS = {
  "image/jpeg": ["jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/avif": ["avif", "heif"],
  "image/gif": ["gif"],
  "image/tiff": ["tiff"],
  "image/svg+xml": ["svg"],
} as const satisfies Record<
  StorageContentType,
  readonly [SandboxImageFormat, ...SandboxImageFormat[]]
>;

export function decodedFormatMatchesDeclaredType(
  declared: StorageContentType,
  decoded: SandboxImageFormat,
): boolean {
  const expected: readonly SandboxImageFormat[] = EXPECTED_FORMATS[declared];
  return expected.includes(decoded);
}

/**
 * How a derivative's content type is spelled to the encoder and on disk.
 *
 * One table, so the encoder the sandbox runs and the extension the pathname
 * carries can never describe different formats. `derivativePathname` in
 * `app/lib/storage/storage-paths.ts` holds the storage half of the same rule.
 */
const SANDBOX_ENCODINGS = {
  "image/jpeg": { format: "jpeg", extension: "jpg" },
  "image/png": { format: "png", extension: "png" },
  "image/webp": { format: "webp", extension: "webp" },
} as const satisfies Record<
  AssetDerivativeContentType,
  { readonly format: string; readonly extension: string }
>;

/** The sharp format name for a derivative's content type. */
export function sandboxEncoderFormat(
  contentType: AssetDerivativeContentType,
): string {
  return SANDBOX_ENCODINGS[contentType].format;
}

/** Where inside the sandbox one derivative is written, and read back from. */
export function sandboxDerivativePath(spec: DerivativeSpec): string {
  return `${SANDBOX_OUTPUT_DIR}/${spec.kind}.${SANDBOX_ENCODINGS[spec.contentType].extension}`;
}
