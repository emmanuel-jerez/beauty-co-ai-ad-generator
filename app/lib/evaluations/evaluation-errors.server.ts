import * as Data from "effect/Data";

export class EvaluationAuthorizationError extends Data.TaggedError(
  "EvaluationAuthorizationError",
)<{
  readonly message: string;
}> {}

export class EvaluationDatasetMismatchError extends Data.TaggedError(
  "EvaluationDatasetMismatchError",
)<{
  readonly message: string;
}> {}
