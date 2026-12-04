import * as Data from "effect/Data";

export type BlobGatewayFailureClassification = "transient" | "terminal";

/**
 * Safe failure emitted for a Blob operation this repository recognizes.
 *
 * Most operations arrive already classified: the SDK's request layer turns a 503
 * into `BlobServiceNotAvailable` and a 429 into `BlobServiceRateLimited`. Reads
 * are the exception — `get` bypasses that layer — so `blob.server.ts` derives
 * the classification for them itself. Whatever the route, the classification is
 * settled before a failure becomes one of these.
 */
export class BlobGatewayError extends Data.TaggedError("BlobGatewayError")<{
  readonly classification: BlobGatewayFailureClassification;
  readonly operation: "head-if-exists" | "delete" | "read" | "write";
  readonly message: string;
}> {}
