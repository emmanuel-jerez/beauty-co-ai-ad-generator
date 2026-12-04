import type { generationAttempts } from "~/lib/db/schema";
import {
  generationCandidateDirectionSchema,
  generationEvaluationSchema,
  type GenerationAttemptId,
  type GenerationCandidateDirection,
} from "~/schemas/generation";

export interface PriorAttemptEvidence {
  readonly attemptId: GenerationAttemptId;
  readonly candidateDirection: GenerationCandidateDirection;
  readonly evaluation: ReturnType<
    typeof generationEvaluationSchema.parse
  > | null;
}

/** Accumulate the bounded authored-safe facts a later attempt must avoid. */
export function rememberPriorAttemptEvidence(
  target: PriorAttemptEvidence[],
  attempt: Pick<
    typeof generationAttempts.$inferSelect,
    "id" | "candidateDirection" | "evaluation"
  >,
): void {
  if (target.some((item) => item.attemptId === attempt.id)) return;
  target.push({
    attemptId: attempt.id,
    candidateDirection: generationCandidateDirectionSchema.parse(
      attempt.candidateDirection,
    ),
    evaluation:
      attempt.evaluation === null
        ? null
        : generationEvaluationSchema.parse(attempt.evaluation),
  });
}

/** Snapshot before provider I/O so later loop mutations cannot change the
 * evidence associated with an already-issued request. */
export function snapshotPriorAttemptEvidence(
  attempts: readonly PriorAttemptEvidence[],
): readonly PriorAttemptEvidence[] {
  return attempts.map((attempt) => ({ ...attempt }));
}
