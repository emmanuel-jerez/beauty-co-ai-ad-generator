import * as Data from "effect/Data";

import type { BlobUploadIntentId } from "~/schemas/storage";

export type UploadExpiryFailureClassification =
  "transient" | "terminal" | "invariant";

export class UploadExpiryClaimError extends Data.TaggedError(
  "UploadExpiryClaimError",
)<{
  readonly classification: UploadExpiryFailureClassification;
  readonly operation: "claim-expired";
  readonly message: string;
}> {}

export class UploadExpiryPersistenceError extends Data.TaggedError(
  "UploadExpiryPersistenceError",
)<{
  readonly classification: UploadExpiryFailureClassification;
  readonly operation:
    "reconcile-upload" | "complete-expiration" | "release-expiration";
  readonly intentId: BlobUploadIntentId;
  readonly message: string;
}> {}

export class UploadExpiryProviderError extends Data.TaggedError(
  "UploadExpiryProviderError",
)<{
  readonly classification: UploadExpiryFailureClassification;
  readonly operation: "inspect-object" | "delete-object";
  readonly intentId: BlobUploadIntentId;
  readonly message: string;
}> {}

export type UploadExpiryOrchestrationError =
  | UploadExpiryClaimError
  | UploadExpiryPersistenceError
  | UploadExpiryProviderError;
