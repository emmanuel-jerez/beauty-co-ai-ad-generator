import type { Database } from "~/lib/db/client.server";
import { embeddingSpaceSchema } from "~/schemas/generation-config";

import { createNoveltyConceptKey } from "./concept-key.server";
import {
  evaluateExactCopy,
  persistExactCopyHashes,
  retentionDeadline,
} from "./exact-copy-store.server";
import { DEFAULT_EXACT_COPY_IMPLEMENTATIONS } from "./exact-copy.server";
import {
  compareStructuredFeatures,
  evaluateFingerprint,
  evaluateJudge,
  requirePrompt,
} from "./fingerprint-store.server";
import { evaluateNoveltyPolicy } from "./novelty-policy";
import { qualityConsistencyFailures } from "./novelty-signals";
import {
  assertEvaluationTime,
  findAttemptReservation,
  findDecision,
  loadContext,
  loadOutput,
  lockWorkflowNovelty,
  persistDecision,
  replayCandidateDecision,
  replayOutputDecision,
  reserveConcept,
  type ReservationEvaluation,
} from "./novelty-store.server";
import type {
  ExactCopyImplementationRegistry,
  ExactCopyKeyResolver,
  NoveltyService,
} from "./novelty.types";

interface NoveltyServiceOptions {
  readonly exactCopyKeys: ExactCopyKeyResolver;
  readonly exactCopyImplementations?: ExactCopyImplementationRegistry;
}

/**
 * Builds the atomic novelty boundary. Provider calls happen before this
 * service; this layer validates their versioned measurements, compares them,
 * reserves the concept, and persists only bounded evidence.
 */
export function createNoveltyService(
  db: Database,
  options: NoveltyServiceOptions,
): NoveltyService {
  const exactCopyImplementations =
    options.exactCopyImplementations ?? DEFAULT_EXACT_COPY_IMPLEMENTATIONS;

  return {
    async evaluateCandidateDirection(input) {
      assertEvaluationTime(input.evaluatedAt);
      embeddingSpaceSchema.parse(input.fingerprint.space);
      return db.transaction(async (tx) => {
        await lockWorkflowNovelty(tx, input.generationWorkflowId);
        const context = await loadContext(tx, input);
        const existing = await findDecision(
          tx,
          input.generationAttemptId,
          "candidate_direction",
        );
        if (existing !== undefined) {
          return replayCandidateDecision(tx, existing, {
            policyId: input.generationPolicyId,
            policy: context.policy,
            measurement: input.fingerprint,
            ...(input.judge === undefined ? {} : { judge: input.judge }),
            promptVersionId: input.promptVersionId,
            generationWorkflowId: input.generationWorkflowId,
            generationAttemptId: input.generationAttemptId,
            candidateDirection: context.attempt.candidateDirection,
          });
        }

        await requirePrompt(tx, input.promptVersionId);
        const fingerprint = await evaluateFingerprint(tx, {
          ...input,
          subject: "candidate_direction",
          policy: context.policy,
        });
        const structured = await compareStructuredFeatures(
          tx,
          input.generationWorkflowId,
          input.generationAttemptId,
          context.attempt.candidateDirection,
          context.policy.novelty.comparisonFeatures,
        );
        const judge = await evaluateJudge(tx, context.policy, input.judge);
        const failures = [...fingerprint.failures, ...structured.failures];
        const provenanceNotes = [
          `prompt_version:${input.promptVersionId}`,
          ...judge.notes,
        ];

        const preliminary = evaluateNoveltyPolicy({
          stage: "candidate_direction",
          policy: context.policy,
          nearestMatches: fingerprint.nearestMatches,
          exactCopy: { status: "not_applicable" },
          judge: judge.signal,
          quality: { status: "not_applicable" },
          reservation: "won",
          structuredFeatureMatches: structured.matches,
          failures,
          provenanceNotes,
        });

        let reservation: ReservationEvaluation = {
          status: "not_applicable",
          reservationId: null,
        };
        if (preliminary.outcome === "novel") {
          if (fingerprint.fingerprintId === null) {
            reservation = { status: "unavailable", reservationId: null };
          } else {
            reservation = await reserveConcept(tx, {
              generationWorkflowId: input.generationWorkflowId,
              generationAttemptId: input.generationAttemptId,
              generationFingerprintId: fingerprint.fingerprintId,
              conceptKey: createNoveltyConceptKey(
                context.attempt.candidateDirection,
              ),
            });
          }
        }

        const decision = evaluateNoveltyPolicy({
          stage: "candidate_direction",
          policy: context.policy,
          nearestMatches: fingerprint.nearestMatches,
          exactCopy: { status: "not_applicable" },
          judge: judge.signal,
          quality: { status: "not_applicable" },
          reservation:
            preliminary.outcome === "novel" ? reservation.status : "won",
          structuredFeatureMatches: structured.matches,
          failures,
          provenanceNotes,
        });
        return persistDecision(tx, {
          generationWorkflowId: input.generationWorkflowId,
          generationAttemptId: input.generationAttemptId,
          generationPolicyId: input.generationPolicyId,
          stage: "candidate_direction",
          decision,
          fingerprintId: fingerprint.fingerprintId,
          reservationId: reservation.reservationId,
        });
      });
    },

    async evaluateOutput(input) {
      assertEvaluationTime(input.evaluatedAt);
      embeddingSpaceSchema.parse(input.fingerprint.space);
      return db.transaction(async (tx) => {
        await lockWorkflowNovelty(tx, input.generationWorkflowId);
        const context = await loadContext(tx, input);
        const output = await loadOutput(tx, input);
        const existing = await findDecision(
          tx,
          input.generationAttemptId,
          "output",
        );
        if (existing !== undefined) {
          return replayOutputDecision(tx, existing, {
            policyId: input.generationPolicyId,
            policy: context.policy,
            measurement: input.fingerprint,
            ...(input.judge === undefined ? {} : { judge: input.judge }),
            promptVersionId: output.promptVersionId,
            generationWorkflowId: input.generationWorkflowId,
            generationAttemptId: input.generationAttemptId,
            candidateDirection: context.attempt.candidateDirection,
          });
        }

        const fingerprint = await evaluateFingerprint(tx, {
          ...input,
          subject: "output",
          policy: context.policy,
        });
        const structured = await compareStructuredFeatures(
          tx,
          input.generationWorkflowId,
          input.generationAttemptId,
          context.attempt.candidateDirection,
          context.policy.novelty.comparisonFeatures,
        );
        const judge = await evaluateJudge(tx, context.policy, input.judge);
        const reservation = await findAttemptReservation(
          tx,
          input.generationWorkflowId,
          input.generationAttemptId,
          context.attempt.candidateDirection,
        );
        const exactCopy = await evaluateExactCopy(tx, {
          outputId: input.generationOutputId,
          content: output.content,
          evaluatedAt: input.evaluatedAt,
          keys: options.exactCopyKeys,
          implementations: exactCopyImplementations,
        });
        const qualityFailures = qualityConsistencyFailures(
          context.policy,
          context.attempt.evaluation,
        );
        const decision = evaluateNoveltyPolicy({
          stage: "output",
          policy: context.policy,
          nearestMatches: fingerprint.nearestMatches,
          exactCopy:
            exactCopy.failures.length === 0
              ? { status: "available", comparisons: exactCopy.comparisons }
              : {
                  status: "unavailable",
                  failure:
                    exactCopy.failures[0] ?? "exact_copy_cohort_unavailable",
                },
          judge: judge.signal,
          quality:
            context.attempt.evaluation === null
              ? {
                  status: "unavailable",
                  failure: "quality_evaluation_unavailable",
                }
              : {
                  status: "available",
                  evaluation: context.attempt.evaluation,
                },
          reservation: reservation.status,
          structuredFeatureMatches: structured.matches,
          failures: [
            ...fingerprint.failures,
            ...structured.failures,
            ...exactCopy.failures,
            ...qualityFailures,
          ],
          provenanceNotes: [
            `prompt_version:${output.promptVersionId}`,
            ...judge.notes,
            ...exactCopy.notes,
          ],
        });

        if (exactCopy.failures.length === 0) {
          await persistExactCopyHashes(tx, {
            outputId: input.generationOutputId,
            policyId: input.generationPolicyId,
            hashes: exactCopy.hashes,
            protectedUntil: retentionDeadline(
              input.evaluatedAt,
              context.policy.retention.exactCopyProtectionDays,
            ),
          });
        }

        return persistDecision(tx, {
          generationWorkflowId: input.generationWorkflowId,
          generationAttemptId: input.generationAttemptId,
          generationPolicyId: input.generationPolicyId,
          stage: "output",
          decision,
          fingerprintId: fingerprint.fingerprintId,
          reservationId: reservation.reservationId,
        });
      });
    },
  };
}
