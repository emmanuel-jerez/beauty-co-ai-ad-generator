import * as Data from "effect/Data";

export class OpenAIRetrievalError extends Data.TaggedError(
  "OpenAIRetrievalError",
)<{
  readonly classification: "transient" | "terminal";
  readonly code: string;
  readonly message: string;
}> {}

export class RetrievalProjectionError extends Data.TaggedError(
  "RetrievalProjectionError",
)<{
  readonly classification: "transient" | "terminal" | "invariant";
  readonly code: string;
  readonly message: string;
  readonly projectionId?: string;
}> {}

export class RetrievalAuthorizationError extends Data.TaggedError(
  "RetrievalAuthorizationError",
)<{
  readonly message: string;
}> {}
