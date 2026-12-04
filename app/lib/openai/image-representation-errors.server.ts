import * as Data from "effect/Data";

export type ImageRepresentationFailureClassification =
  "transient" | "terminal" | "invariant";

export type ImageRepresentationErrorCode =
  | "configuration"
  | "deadline"
  | "incomplete"
  | "invalid_event"
  | "invalid_response"
  | "not_eligible"
  | "not_found"
  | "persistence"
  | "provider_refusal"
  | "provider_request"
  | "provider_server"
  | "rate_limited"
  | "storage"
  | "transport"
  | "unsupported_version";

/** Authored-safe expected failure from the OpenAI Responses boundary. */
export class OpenAIImageProfileError extends Data.TaggedError(
  "OpenAIImageProfileError",
)<{
  readonly classification: ImageRepresentationFailureClassification;
  readonly code: ImageRepresentationErrorCode;
  readonly message: string;
}> {}

/** Typed orchestration failure that the durable outbox classifies. */
export class ImageRepresentationAttemptError extends Data.TaggedError(
  "ImageRepresentationAttemptError",
)<{
  readonly classification: ImageRepresentationFailureClassification;
  readonly code: ImageRepresentationErrorCode;
  readonly jobId: string;
  readonly message: string;
}> {}
