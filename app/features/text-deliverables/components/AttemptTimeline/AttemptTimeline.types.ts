import type {
  GenerationCandidateDirection,
  GenerationEvaluation,
} from "~/schemas/generation";

/**
 * One bounded attempt inside a run, as the durable read model returns it. A
 * rejected attempt is deliberately still here: it is the avoidance context
 * later attempts in the same active cycle received (§12), and hiding it would
 * misreport what the retry actually knew.
 */
export interface AttemptTimelineRow {
  readonly id: string;
  readonly attemptNumber: number;
  readonly status: string;
  readonly candidateDirection: GenerationCandidateDirection;
  readonly evaluation: GenerationEvaluation | null;
  readonly errorCode: string | null;
}

export interface AttemptTimelineProps {
  readonly attempts: readonly AttemptTimelineRow[];
}
