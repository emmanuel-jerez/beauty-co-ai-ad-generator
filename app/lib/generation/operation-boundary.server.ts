export const GENERATION_PROVIDER_OPERATION_TIMEOUT_MS = 240_000;
export const GENERATION_BLOB_OPERATION_TIMEOUT_MS = 30_000;

export interface GenerationOperationBoundary {
  /** Read at the authorization edge, never once for an entire workflow step. */
  readonly now: () => Date;
  /** A fresh deadline for exactly one provider request. */
  readonly providerSignal: () => AbortSignal;
  /** A fresh deadline for exactly one private-Blob request. */
  readonly blobSignal: () => AbortSignal;
}

/**
 * Vercel Workflow owns these deadlines and hands the resulting boundary to the
 * kernel. Each call receives a new signal so one slow operation cannot spend a
 * later operation's budget or leave an SDK retry ladder running indefinitely.
 */
export function createGenerationOperationBoundary(
  input: {
    readonly now?: () => Date;
    readonly providerTimeoutMs?: number;
    readonly blobTimeoutMs?: number;
  } = {},
): GenerationOperationBoundary {
  const providerTimeoutMs =
    input.providerTimeoutMs ?? GENERATION_PROVIDER_OPERATION_TIMEOUT_MS;
  const blobTimeoutMs =
    input.blobTimeoutMs ?? GENERATION_BLOB_OPERATION_TIMEOUT_MS;
  requireTimeout(providerTimeoutMs);
  requireTimeout(blobTimeoutMs);
  return {
    now: input.now ?? (() => new Date()),
    providerSignal: () => AbortSignal.timeout(providerTimeoutMs),
    blobSignal: () => AbortSignal.timeout(blobTimeoutMs),
  };
}

function requireTimeout(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Generation operation timeouts must be positive integers.");
  }
}
