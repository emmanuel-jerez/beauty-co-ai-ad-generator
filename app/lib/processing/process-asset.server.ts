import { createHash } from "node:crypto";

import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { derivativePathname } from "~/lib/storage/storage-paths";
import { sha256ChecksumSchema, type Sha256Checksum } from "~/schemas/asset";
import type { DerivativePathname, StorageContentType } from "~/schemas/storage";
import {
  assetRejectionReason,
  type AssetRejectionReasonKey,
  type SandboxDerivativeReport,
  type SandboxProcessedReport,
} from "~/schemas/asset-processing";

import {
  AssetProcessingBlobService,
  AssetProcessingDaoService,
  type AssetProcessingBlobService as AssetProcessingBlobServiceType,
  type AssetProcessingDaoService as AssetProcessingDaoServiceType,
} from "./asset-processing-services.server";
import {
  AssetProcessingClaimError,
  SandboxLifecycleError,
  isRetryableProcessingFailure,
  type AssetProcessingError,
} from "./processing-errors.server";
import {
  DEFAULT_IN_PROCESS_PROVIDER_RETRIES,
  DERIVATIVE_SPECS,
  DERIVATIVE_WRITE_CONCURRENCY,
  decodedFormatMatchesDeclaredType,
  type DerivativeSpec,
} from "./processing-policy";
import { SandboxService, type ProcessingSandbox } from "./sandbox.server";
import type {
  AssetProcessingOutcome,
  AssetProcessingWork,
  PersistedDerivative,
  RecordProcessingOutcomeResult,
} from "./processing.types";

/**
 * One asset, from a quarantined original to `ready` or `rejected`.
 *
 * The order of the steps below is the product requirement, not an
 * implementation detail (product brief §10.6–10.8):
 *
 * 1. take the asset, guarded, so two workers cannot both start on it;
 * 2. read the original into this process, because the sandbox holds no storage
 *    credential and never will;
 * 3. start a sandbox and seed it while it can still reach a registry;
 * 4. **close its network**;
 * 5. only then let the untrusted bytes in;
 * 6. decode, and collect the safe rasters while the sandbox is still alive;
 * 7. release the sandbox — on success, on failure, on a defect, and on
 *    interruption, because it is scoped;
 * 8. store the derivatives, then record the outcome atomically.
 *
 * Step 7 is where malware scanning goes when it arrives (§14 asks for a clear
 * hook before an asset becomes `ready`, and the plan defers the scanner itself
 * to post-launch hardening): the bytes are out, the sandbox is gone, and nothing
 * has been recorded yet, so a refusal there is an ordinary rejection rather than
 * a state to unwind.
 *
 * Nothing but identifiers and small metadata crosses out of step 6, and no
 * derivative byte is ever handed back to a later invocation (§10.8, §17).
 *
 * A file this pipeline refuses is not a failure of this function. It returns
 * `rejected` with one of the fixed reasons in `app/schemas/asset-processing.ts`,
 * because the pipeline did exactly what it exists to do. The error channel is
 * for the cases where this deployment, not the upload, is what went wrong.
 */

export interface ProcessAssetInput {
  readonly assetId: string;
  /** The upload ceiling this deployment enforces, as a read guard. */
  readonly maximumOriginalBytes: number;
  /** The content types this deployment currently admits (§27.3). */
  readonly allowedContentTypes: readonly StorageContentType[];
  readonly inProcessProviderRetries?: number;
}

type ProcessAssetRequirements =
  | AssetProcessingDaoServiceType
  | AssetProcessingBlobServiceType
  | SandboxService;

/** What the sandbox produced, still described rather than stored. */
interface SandboxProduct {
  readonly report: SandboxProcessedReport;
  readonly collected: ReadonlyArray<{
    readonly spec: DerivativeSpec;
    readonly report: SandboxDerivativeReport;
    readonly bytes: Uint8Array;
  }>;
}

type SandboxAttempt =
  | { readonly status: "produced"; readonly product: SandboxProduct }
  | {
      readonly status: "rejected";
      readonly reasonKey: AssetRejectionReasonKey;
    };

export const processAssetEffect: (
  input: ProcessAssetInput,
) => Effect.Effect<
  AssetProcessingOutcome,
  AssetProcessingError,
  ProcessAssetRequirements
> = Effect.fn("processing.processAsset")(function (
  input: ProcessAssetInput,
): Effect.Effect<
  AssetProcessingOutcome,
  AssetProcessingError,
  ProcessAssetRequirements
> {
  return Effect.gen(function* () {
    const dao = yield* AssetProcessingDaoService;
    const claim = yield* dao.claimForProcessing({ assetId: input.assetId });

    if (claim.status === "not-found") {
      return yield* Effect.fail(
        new AssetProcessingClaimError({
          classification: "terminal",
          operation: "not-found",
          assetId: input.assetId,
          message: "Processing was asked for an asset that does not exist.",
        }),
      );
    }
    if (claim.status === "not-claimable") {
      return yield* Effect.fail(
        new AssetProcessingClaimError({
          classification: "invariant",
          operation: "unexpected-state",
          assetId: input.assetId,
          message:
            claim.detail === "no-upload-intent"
              ? "The asset has no recorded upload, so there is no original to process."
              : "The asset was not in a state processing may act on.",
        }),
      );
    }
    if (claim.status === "already-terminal") {
      // A replayed event, which the outbox is allowed to produce. The work is
      // already done, so reporting success is what lets the row finish.
      return {
        status: "skipped",
        assetId: input.assetId,
        processingStatus: claim.processingStatus,
      };
    }

    const work: AssetProcessingWork = claim.work;

    // Checked again here, not only at upload: an operator who narrows the
    // deployment's allowlist expects the narrower list to hold for everything
    // still in flight, and this is the last point before bytes are decoded.
    if (!input.allowedContentTypes.includes(work.contentType)) {
      return yield* rejectAsset(dao, work, "formatNotAllowed");
    }

    const attempt: SandboxAttempt = yield* runSandbox(input, work);
    if (attempt.status === "rejected") {
      return yield* rejectAsset(dao, work, attempt.reasonKey);
    }

    const derivatives: PersistedDerivative[] = yield* storeDerivatives(
      input,
      work,
      attempt.product,
    );

    const recorded: RecordProcessingOutcomeResult = yield* dao.recordProcessed({
      assetId: work.assetId,
      checksumSha256: attempt.product.report.checksumSha256,
      pixelWidth: attempt.product.report.pixelWidth,
      pixelHeight: attempt.product.report.pixelHeight,
      sizeInBytes: attempt.product.report.sizeInBytes,
      derivatives,
    });

    // A lost race is not a failure: something terminal happened to the asset
    // while the sandbox worked, in practice the quarantine window closing under
    // it. The derivative objects that were already written are left for the
    // storage reconciliation sweep (§17) rather than deleted from here, where
    // what happened is not known.
    return recorded.recorded
      ? {
          status: "ready",
          assetId: work.assetId,
          derivatives: derivatives.length,
        }
      : {
          status: "skipped",
          assetId: work.assetId,
          processingStatus: recorded.processingStatus,
        };
  });
});

/**
 * Everything that happens while a sandbox exists, and nothing that does not.
 *
 * `Effect.scoped` is the whole safety argument: the sandbox is released when this
 * expression finishes, however it finishes. The derivative bytes are collected
 * inside it because a stopped sandbox has no files left to read — which is also
 * why this returns bytes rather than a live handle.
 */
const runSandbox: (
  input: ProcessAssetInput,
  work: AssetProcessingWork,
) => Effect.Effect<
  SandboxAttempt,
  AssetProcessingError,
  ProcessAssetRequirements
> = Effect.fn("processing.runSandbox")(function (
  input: ProcessAssetInput,
  work: AssetProcessingWork,
) {
  return Effect.gen(function* () {
    const blob = yield* AssetProcessingBlobService;
    const sandboxes = yield* SandboxService;

    // Read before the sandbox exists, so a store that cannot serve the original
    // costs nothing to find out about.
    const original: Uint8Array = yield* withProviderRetry(
      blob.readOriginal({
        assetId: work.assetId,
        pathname: work.pathname,
        maximumBytes: input.maximumOriginalBytes,
      }),
      input.inProcessProviderRetries,
    );

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const sandbox: ProcessingSandbox = yield* sandboxes.acquire(
          work.assetId,
        );

        yield* sandbox.installDecoder();
        // The line the whole arrangement exists for. Everything above ran with
        // the sandbox able to reach a registry and nothing untrusted inside it;
        // everything below has an untrusted file in it and no network at all
        // (§10.6, invariant 3).
        yield* sandbox.denyNetwork();
        yield* sandbox.transferOriginal(original);

        const report = yield* sandbox.decode();

        // Before the outcome is read, and that ordering is the point. The
        // decoder hashed the bytes it actually received; comparing them against
        // the bytes this process sent is what tells a file that arrived short
        // from a file that is genuinely unreadable. A short transfer decodes as
        // a corrupt image, so on the rejected path this check is the only thing
        // standing between a transfer fault and a permanent, uploader-visible
        // refusal of a good file. It also makes the checksum of record describe
        // the stored original rather than whatever turned up.
        if (report.checksumSha256 !== sha256Hex(original)) {
          return yield* Effect.fail(
            new SandboxLifecycleError({
              classification: "transient",
              operation: "transfer-in",
              assetId: work.assetId,
              message:
                "The original did not survive the transfer into the sandbox intact.",
            }),
          );
        }

        if (report.outcome === "rejected") {
          return { status: "rejected", reasonKey: report.failure } as const;
        }

        // What the uploader declared against what actually decoded. A file
        // uploaded as `image/png` that turns out to be SVG is refused here
        // rather than previewed (§10.7, invariant 8).
        if (
          !decodedFormatMatchesDeclaredType(work.contentType, report.format)
        ) {
          return {
            status: "rejected",
            reasonKey: "contentTypeMismatch",
          } as const;
        }

        const collected: Array<{
          spec: DerivativeSpec;
          report: SandboxDerivativeReport;
          bytes: Uint8Array;
        }> = [];
        for (const spec of DERIVATIVE_SPECS) {
          const described: SandboxDerivativeReport | undefined =
            report.derivatives.find((one) => one.kind === spec.kind);
          if (described === undefined) {
            // `parseSandboxReport` already refuses a report missing a kind, so
            // reaching here means the specs and the report disagree about which
            // kinds exist — a mistake in this repository, not in the file.
            return yield* Effect.fail(
              new SandboxLifecycleError({
                classification: "invariant",
                operation: "read-report",
                assetId: work.assetId,
                message:
                  "The processing sandbox did not describe every rendition this deployment asks for.",
              }),
            );
          }

          const bytes: Uint8Array = yield* sandbox.collectDerivative(spec);
          if (sha256Hex(bytes) !== described.checksumSha256) {
            // The control plane moved the bytes; this proves it moved all of
            // them. A mismatch is worth another attempt rather than a rejection.
            return yield* Effect.fail(
              new SandboxLifecycleError({
                classification: "transient",
                operation: "transfer-out",
                assetId: work.assetId,
                message:
                  "A derivative did not survive the transfer out of the sandbox intact.",
              }),
            );
          }
          collected.push({ spec, report: described, bytes });
        }

        return {
          status: "produced",
          product: { report, collected },
        } as const;
      }),
    );
  });
});

/**
 * Put the safe rasters in the store, then hand back what to write down.
 *
 * Bytes first, rows second, on purpose. A row that names an object which is not
 * there would make the Library show a broken preview with nothing to explain it;
 * an object with no row yet is invisible and is overwritten by the next attempt
 * at the same pathname.
 */
const storeDerivatives: (
  input: ProcessAssetInput,
  work: AssetProcessingWork,
  product: SandboxProduct,
) => Effect.Effect<
  PersistedDerivative[],
  AssetProcessingError,
  AssetProcessingBlobServiceType
> = Effect.fn("processing.storeDerivatives")(function (
  input: ProcessAssetInput,
  work: AssetProcessingWork,
  product: SandboxProduct,
) {
  return Effect.gen(function* () {
    const blob = yield* AssetProcessingBlobService;
    return yield* Effect.forEach(
      product.collected,
      (collected) => {
        const pathname: DerivativePathname = derivativePathname(
          work.assetId,
          collected.spec.kind,
          collected.spec.contentType,
        );
        return withProviderRetry(
          blob.writeDerivative({
            assetId: work.assetId,
            pathname,
            contentType: collected.spec.contentType,
            bytes: collected.bytes,
          }),
          input.inProcessProviderRetries,
        ).pipe(
          Effect.as<PersistedDerivative>({
            kind: collected.spec.kind,
            pathname,
            contentType: collected.spec.contentType,
            pixelWidth: collected.report.pixelWidth,
            pixelHeight: collected.report.pixelHeight,
            sizeInBytes: collected.report.sizeInBytes,
            checksumSha256: collected.report.checksumSha256,
          }),
        );
      },
      { concurrency: DERIVATIVE_WRITE_CONCURRENCY },
    );
  });
});

const rejectAsset: (
  dao: AssetProcessingDaoServiceType,
  work: AssetProcessingWork,
  reasonKey: AssetRejectionReasonKey,
) => Effect.Effect<AssetProcessingOutcome, AssetProcessingError> = Effect.fn(
  "processing.rejectAsset",
)(function (
  dao: AssetProcessingDaoServiceType,
  work: AssetProcessingWork,
  reasonKey: AssetRejectionReasonKey,
) {
  return dao
    .recordRejected({
      assetId: work.assetId,
      reason: assetRejectionReason(reasonKey),
      reasonKey,
    })
    .pipe(
      Effect.map(
        (result: RecordProcessingOutcomeResult): AssetProcessingOutcome =>
          result.recorded
            ? { status: "rejected", assetId: work.assetId, reasonKey }
            : {
                status: "skipped",
                assetId: work.assetId,
                processingStatus: result.processingStatus,
              },
      ),
    );
});

const withProviderRetry: <A, E extends AssetProcessingError>(
  effect: Effect.Effect<A, E>,
  configuredRetries: number | undefined,
) => Effect.Effect<A, E> = Effect.fn("processing.withProviderRetry")(function <
  A,
  E extends AssetProcessingError,
>(effect: Effect.Effect<A, E>, configuredRetries: number | undefined) {
  const retries: number = Math.max(
    0,
    Math.floor(configuredRetries ?? DEFAULT_IN_PROCESS_PROVIDER_RETRIES),
  );
  return effect.pipe(
    Effect.retry(
      Schedule.recurs(retries).pipe(
        Schedule.whileInput((error: E) => isRetryableProcessingFailure(error)),
      ),
    ),
  );
});

function sha256Hex(bytes: Uint8Array): Sha256Checksum {
  return sha256ChecksumSchema.parse(
    createHash("sha256").update(bytes).digest("hex"),
  );
}
