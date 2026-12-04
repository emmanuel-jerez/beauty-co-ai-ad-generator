import { and, asc, eq, sql } from "drizzle-orm";

import type { DatabaseTransaction } from "~/lib/db/client.server";
import type { GenerationNoveltyDecision } from "~/lib/db/db.types";
import {
  generationAttempts,
  generationFingerprints,
  generationNoveltyDecisions,
  generationNoveltyReservations,
  generationOutputs,
  generationPolicies,
  generationWorkflows,
} from "~/lib/db/schema";
import {
  generationOutputContentSchema,
  type GenerationAttemptId,
  type GenerationCandidateDirection,
  type GenerationWorkflowId,
} from "~/schemas/generation";
import {
  generationPolicyConfigSchema,
  type GenerationPolicyConfig,
  type GenerationPolicyId,
  type PromptVersionId,
} from "~/schemas/generation-config";
import {
  noveltyEvidenceSchema,
  type GenerationFingerprintId,
  type NoveltyConceptKey,
  type NoveltyDecisionStage,
  type NoveltyReservationId,
} from "~/schemas/novelty";

import { createNoveltyConceptKey } from "./concept-key.server";
import { NoveltyStateError } from "./novelty-errors.server";
import {
  fingerprintMeasurementFailure,
  judgeResultMatchesEvidence,
  persistedFingerprintMatches,
} from "./novelty-signals";
import type {
  CandidateAttemptContext,
  FingerprintMeasurement,
  NoveltyJudgeResult,
  NoveltyPolicyDecision,
  OutputNoveltyInput,
  PersistedNoveltyResult,
  ReservationPolicySignal,
} from "./novelty.types";

export interface LockedContext {
  readonly attempt: CandidateAttemptContext;
  readonly policy: GenerationPolicyConfig;
}

export interface ReservationEvaluation {
  readonly status: ReservationPolicySignal;
  readonly reservationId: NoveltyReservationId | null;
}

/** Serializes semantic comparison and reservation within one workflow. */
export async function lockWorkflowNovelty(
  tx: DatabaseTransaction,
  workflowId: GenerationWorkflowId,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${workflowId}::text, 0))`,
  );
}

export async function loadContext(
  tx: DatabaseTransaction,
  input: {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly generationPolicyId: GenerationPolicyId;
  },
): Promise<LockedContext> {
  const attemptRows = await tx
    .select({
      candidateDirection: generationAttempts.candidateDirection,
      evaluation: generationAttempts.evaluation,
    })
    .from(generationAttempts)
    .innerJoin(
      generationWorkflows,
      eq(generationWorkflows.id, generationAttempts.generationWorkflowId),
    )
    .where(
      and(
        eq(generationAttempts.id, input.generationAttemptId),
        eq(generationAttempts.generationWorkflowId, input.generationWorkflowId),
      ),
    )
    .limit(1)
    .for("share");
  const attempt = attemptRows[0];
  if (attempt === undefined) {
    throw new NoveltyStateError(
      "attempt_not_found",
      "The novelty attempt does not belong to the requested workflow.",
    );
  }

  const policyRows = await tx
    .select({ config: generationPolicies.config })
    .from(generationPolicies)
    .where(eq(generationPolicies.id, input.generationPolicyId))
    .limit(1)
    .for("share");
  const policyRow = policyRows[0];
  if (policyRow === undefined) {
    throw new NoveltyStateError(
      "policy_not_found",
      "The requested generation policy does not exist.",
    );
  }
  const parsed = generationPolicyConfigSchema.safeParse(policyRow.config);
  if (!parsed.success) {
    throw new NoveltyStateError(
      "policy_invalid",
      "The requested generation policy is not executable.",
    );
  }
  return { attempt, policy: parsed.data };
}

export async function findDecision(
  tx: DatabaseTransaction,
  attemptId: GenerationAttemptId,
  stage: NoveltyDecisionStage,
): Promise<GenerationNoveltyDecision | undefined> {
  const rows = await tx
    .select()
    .from(generationNoveltyDecisions)
    .where(
      and(
        eq(generationNoveltyDecisions.generationAttemptId, attemptId),
        eq(generationNoveltyDecisions.stage, stage),
      ),
    )
    .limit(1);
  return rows[0];
}

interface ReplayInput {
  readonly policyId: GenerationPolicyId;
  readonly policy: GenerationPolicyConfig;
  readonly measurement: FingerprintMeasurement;
  readonly judge?: NoveltyJudgeResult;
  readonly promptVersionId?: PromptVersionId;
}

async function validateReplayResult(
  tx: DatabaseTransaction,
  decision: GenerationNoveltyDecision,
  input: ReplayInput,
): Promise<PersistedNoveltyResult> {
  const evidence = noveltyEvidenceSchema.parse(decision.evidence);
  if (
    decision.generationPolicyId !== input.policyId ||
    (input.promptVersionId !== undefined &&
      !evidence.notes.includes(`prompt_version:${input.promptVersionId}`)) ||
    !judgeResultMatchesEvidence(input.judge, evidence.notes)
  ) {
    throw new NoveltyStateError(
      "replay_conflict",
      "The novelty replay does not match the persisted decision provenance.",
    );
  }
  const fingerprintRows = await tx
    .select()
    .from(generationFingerprints)
    .where(
      and(
        eq(
          generationFingerprints.generationAttemptId,
          decision.generationAttemptId,
        ),
        eq(generationFingerprints.subject, decision.stage),
        eq(generationFingerprints.generationPolicyId, input.policyId),
      ),
    )
    .orderBy(asc(generationFingerprints.createdAt))
    .limit(2);
  const fingerprint = fingerprintRows[0];
  if (fingerprint === undefined) {
    const failure = fingerprintMeasurementFailure(
      input.policy,
      input.measurement,
    );
    if (
      fingerprintRows.length !== 0 ||
      failure === undefined ||
      !evidence.notes.includes(`failure:${failure}`)
    ) {
      throw new NoveltyStateError(
        "replay_conflict",
        "The novelty replay does not match the persisted fingerprint provenance.",
      );
    }
  } else if (
    fingerprintRows.length !== 1 ||
    !persistedFingerprintMatches(fingerprint, input.measurement)
  ) {
    throw new NoveltyStateError(
      "replay_conflict",
      "The novelty replay does not match the persisted fingerprint provenance.",
    );
  }
  return {
    replayed: true,
    decisionId: decision.id,
    outcome: decision.outcome,
    evidence,
    fingerprintId: fingerprint?.id ?? null,
    reservationId: decision.noveltyReservationId,
  };
}

/**
 * Candidate replay is a bounded state machine across the immutable decision
 * and its mutable pre-effect reservation:
 *
 * - a non-novel decision replays without claiming a concept;
 * - an exact reserved claim is already reconciled;
 * - the same exact released claim moves back to reserved atomically;
 * - a missing or mismatched claim fails closed.
 */
export async function replayCandidateDecision(
  tx: DatabaseTransaction,
  decision: GenerationNoveltyDecision,
  input: ReplayInput & {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly candidateDirection: GenerationCandidateDirection;
  },
): Promise<PersistedNoveltyResult> {
  const result = await validateReplayResult(tx, decision, input);
  if (result.outcome !== "novel") return result;
  if (decision.noveltyReservationId === null || result.fingerprintId === null) {
    throw replayReservationConflict();
  }

  const reservation = await loadReplayReservation(
    tx,
    decision.noveltyReservationId,
  );
  if (
    reservation.generationWorkflowId !== input.generationWorkflowId ||
    reservation.generationAttemptId !== input.generationAttemptId ||
    reservation.generationFingerprintId !== result.fingerprintId ||
    reservation.conceptKey !== createNoveltyConceptKey(input.candidateDirection)
  ) {
    throw replayReservationConflict();
  }
  if (reservation.status === "released") {
    const updated = await tx
      .update(generationNoveltyReservations)
      .set({ status: "reserved", releasedAt: null })
      .where(eq(generationNoveltyReservations.id, reservation.id))
      .returning({ id: generationNoveltyReservations.id });
    if (updated.length !== 1) throw replayReservationConflict();
  }
  return { ...result, reservationId: reservation.id };
}

/** Output replay may consume only the active reservation used originally. */
export async function replayOutputDecision(
  tx: DatabaseTransaction,
  decision: GenerationNoveltyDecision,
  input: ReplayInput & {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly candidateDirection: GenerationCandidateDirection;
  },
): Promise<PersistedNoveltyResult> {
  const result = await validateReplayResult(tx, decision, input);
  if (decision.noveltyReservationId === null) {
    if (result.outcome === "novel") throw replayReservationConflict();
    return result;
  }
  const reservation = await loadReplayReservation(
    tx,
    decision.noveltyReservationId,
  );
  if (
    reservation.generationWorkflowId !== input.generationWorkflowId ||
    reservation.generationAttemptId !== input.generationAttemptId ||
    reservation.conceptKey !==
      createNoveltyConceptKey(input.candidateDirection) ||
    reservation.status !== "reserved"
  ) {
    throw replayReservationConflict();
  }
  return { ...result, reservationId: reservation.id };
}

async function loadReplayReservation(
  tx: DatabaseTransaction,
  reservationId: NoveltyReservationId,
): Promise<typeof generationNoveltyReservations.$inferSelect> {
  const rows = await tx
    .select()
    .from(generationNoveltyReservations)
    .where(eq(generationNoveltyReservations.id, reservationId))
    .limit(1)
    .for("update");
  const reservation = rows[0];
  if (reservation === undefined) throw replayReservationConflict();
  return reservation;
}

function replayReservationConflict(): NoveltyStateError {
  return new NoveltyStateError(
    "replay_conflict",
    "The novelty replay does not match the persisted reservation state.",
  );
}

export async function reserveConcept(
  tx: DatabaseTransaction,
  input: {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly generationFingerprintId: GenerationFingerprintId;
    readonly conceptKey: NoveltyConceptKey;
  },
): Promise<ReservationEvaluation> {
  const inserted = await tx
    .insert(generationNoveltyReservations)
    .values({
      generationWorkflowId: input.generationWorkflowId,
      generationAttemptId: input.generationAttemptId,
      generationFingerprintId: input.generationFingerprintId,
      conceptKey: input.conceptKey,
    })
    .onConflictDoNothing({
      target: [
        generationNoveltyReservations.generationWorkflowId,
        generationNoveltyReservations.conceptKey,
      ],
    })
    .returning();
  const created = inserted[0];
  if (created !== undefined) {
    return { status: "won", reservationId: created.id };
  }

  const rows = await tx
    .select()
    .from(generationNoveltyReservations)
    .where(
      and(
        eq(
          generationNoveltyReservations.generationWorkflowId,
          input.generationWorkflowId,
        ),
        eq(generationNoveltyReservations.conceptKey, input.conceptKey),
      ),
    )
    .limit(1)
    .for("update");
  const existing = rows[0];
  if (existing === undefined) {
    return { status: "unavailable", reservationId: null };
  }
  if (existing.generationAttemptId !== input.generationAttemptId) {
    return { status: "conflict", reservationId: null };
  }
  if (
    existing.generationFingerprintId !== null &&
    existing.generationFingerprintId !== input.generationFingerprintId
  ) {
    return { status: "unavailable", reservationId: existing.id };
  }
  if (existing.status === "released") {
    return { status: "unavailable", reservationId: existing.id };
  }
  if (existing.generationFingerprintId === null) {
    await tx
      .update(generationNoveltyReservations)
      .set({ generationFingerprintId: input.generationFingerprintId })
      .where(eq(generationNoveltyReservations.id, existing.id));
  }
  return { status: "already_held", reservationId: existing.id };
}

export async function findAttemptReservation(
  tx: DatabaseTransaction,
  workflowId: GenerationWorkflowId,
  attemptId: GenerationAttemptId,
  direction: GenerationCandidateDirection,
): Promise<ReservationEvaluation> {
  const rows = await tx
    .select()
    .from(generationNoveltyReservations)
    .where(
      and(
        eq(generationNoveltyReservations.generationWorkflowId, workflowId),
        eq(generationNoveltyReservations.generationAttemptId, attemptId),
        eq(
          generationNoveltyReservations.conceptKey,
          createNoveltyConceptKey(direction),
        ),
      ),
    )
    .limit(1);
  const reservation = rows[0];
  if (reservation === undefined || reservation.status !== "reserved") {
    return { status: "unavailable", reservationId: null };
  }
  return { status: "already_held", reservationId: reservation.id };
}

export async function loadOutput(
  tx: DatabaseTransaction,
  input: OutputNoveltyInput,
): Promise<{
  readonly content: ReturnType<typeof generationOutputContentSchema.parse>;
  readonly promptVersionId: PromptVersionId;
}> {
  const rows = await tx
    .select({
      content: generationOutputs.content,
      promptVersionId: generationOutputs.promptVersionId,
    })
    .from(generationOutputs)
    .where(
      and(
        eq(generationOutputs.id, input.generationOutputId),
        eq(generationOutputs.generationWorkflowId, input.generationWorkflowId),
        eq(generationOutputs.generationAttemptId, input.generationAttemptId),
      ),
    )
    .limit(1)
    .for("share");
  const output = rows[0];
  if (output === undefined) {
    throw new NoveltyStateError(
      "output_not_found",
      "The novelty output does not belong to the requested attempt.",
    );
  }
  return {
    content: generationOutputContentSchema.parse(output.content),
    promptVersionId: output.promptVersionId,
  };
}

export async function persistDecision(
  tx: DatabaseTransaction,
  input: {
    readonly generationWorkflowId: GenerationWorkflowId;
    readonly generationAttemptId: GenerationAttemptId;
    readonly generationPolicyId: GenerationPolicyId;
    readonly stage: NoveltyDecisionStage;
    readonly decision: NoveltyPolicyDecision;
    readonly fingerprintId: GenerationFingerprintId | null;
    readonly reservationId: NoveltyReservationId | null;
  },
): Promise<PersistedNoveltyResult> {
  const rows = await tx
    .insert(generationNoveltyDecisions)
    .values({
      generationWorkflowId: input.generationWorkflowId,
      generationAttemptId: input.generationAttemptId,
      generationPolicyId: input.generationPolicyId,
      stage: input.stage,
      outcome: input.decision.outcome,
      noveltyReservationId: input.reservationId,
      evidence: noveltyEvidenceSchema.parse(input.decision.evidence),
    })
    .returning();
  const decision = rows[0];
  if (decision === undefined) {
    throw new NoveltyStateError(
      "replay_conflict",
      "The novelty decision could not be persisted.",
    );
  }
  return {
    replayed: false,
    decisionId: decision.id,
    outcome: decision.outcome,
    evidence: noveltyEvidenceSchema.parse(decision.evidence),
    fingerprintId: input.fingerprintId,
    reservationId: decision.noveltyReservationId,
  };
}

export function assertEvaluationTime(value: Date): void {
  if (!Number.isFinite(value.getTime())) {
    throw new NoveltyStateError(
      "invalid_evaluation_time",
      "The novelty evaluation time is invalid.",
    );
  }
}
