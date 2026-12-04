import * as Data from "effect/Data";

/**
 * The expected failures of asset processing, and what each one means for retry.
 *
 * Same three classifications the outbox and the expiry sweep use, for the same
 * reason: the durable layer decides whether to try again, and it can only decide
 * that from a word this code puts on the failure.
 *
 * - `transient` — infrastructure had a bad moment. Worth another attempt.
 * - `terminal` — trying again will produce the same answer.
 * - `invariant` — something this application believed turned out to be false.
 *   Not retryable, and worth a person's attention.
 *
 * What is deliberately absent is a failure meaning "the file was bad". A
 * rejected upload is not an error at all: the pipeline did its job, the asset
 * reached `rejected` with a recorded reason, and the outbox event is done. It
 * travels as an outcome (`processing.types.ts`), not through this channel.
 */
export type ProcessingFailureClassification =
  "transient" | "terminal" | "invariant";

/**
 * Taking ownership of the asset the event names, or failing to.
 *
 * `not-found` earns its own operation because it is the one case that says
 * something about the event rather than about the database: an event naming an
 * asset that does not exist can never succeed, so it must not consume five
 * attempts on the way to the same conclusion.
 */
export class AssetProcessingClaimError extends Data.TaggedError(
  "AssetProcessingClaimError",
)<{
  readonly classification: ProcessingFailureClassification;
  readonly operation: "claim" | "not-found" | "unexpected-state";
  readonly assetId: string;
  readonly message: string;
}> {}

/**
 * Something went wrong with the sandbox itself, or with the bytes crossing its
 * control plane.
 *
 * `stop` is here so that a cleanup failure is a *reportable* outcome rather than
 * a swallowed one, even though the scope's release path never lets it fail the
 * program: the asset's own result does not depend on the sandbox shutting down
 * cleanly, but an operator still needs to know that one did not.
 */
export class SandboxLifecycleError extends Data.TaggedError(
  "SandboxLifecycleError",
)<{
  readonly classification: ProcessingFailureClassification;
  readonly operation:
    | "create"
    | "install-decoder"
    | "deny-network"
    | "transfer-in"
    | "decode"
    | "read-report"
    | "transfer-out"
    | "stop"
    /**
     * The per-asset deadline expired. Filed here rather than under its own tag
     * because the sandbox step is what the deadline exists to bound and what
     * overwhelmingly consumes it; the interruption it causes is also what proves
     * the scoped release runs.
     */
    | "deadline";
  readonly assetId: string;
  readonly message: string;
}> {}

/** The private Blob store could not hand over an original or take a derivative. */
export class AssetProcessingProviderError extends Data.TaggedError(
  "AssetProcessingProviderError",
)<{
  readonly classification: ProcessingFailureClassification;
  readonly operation: "read-original" | "write-derivative";
  readonly assetId: string;
  readonly message: string;
}> {}

/** A processing outcome could not be written down. */
export class AssetProcessingPersistenceError extends Data.TaggedError(
  "AssetProcessingPersistenceError",
)<{
  readonly classification: ProcessingFailureClassification;
  readonly operation: "record-ready" | "record-rejected";
  readonly assetId: string;
  readonly message: string;
}> {}

export type AssetProcessingError =
  | AssetProcessingClaimError
  | SandboxLifecycleError
  | AssetProcessingProviderError
  | AssetProcessingPersistenceError;

/**
 * Whether the durable layer should try this failure again.
 *
 * One function, so "which classifications are retryable" is answered once. A
 * bounded in-process retry and the outbox's persisted retry both ask it, which
 * is what keeps them from disagreeing about the same error.
 */
export function isRetryableProcessingFailure(
  error: AssetProcessingError,
): boolean {
  return error.classification === "transient";
}
