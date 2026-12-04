export type NoveltyStateErrorCode =
  | "attempt_not_found"
  | "fingerprint_conflict"
  | "invalid_evaluation_time"
  | "output_not_found"
  | "policy_invalid"
  | "policy_not_found"
  | "prompt_not_found"
  | "replay_conflict";

export class NoveltyStateError extends Error {
  readonly code: NoveltyStateErrorCode;

  constructor(code: NoveltyStateErrorCode, message: string) {
    super(message);
    this.name = "NoveltyStateError";
    this.code = code;
  }
}
