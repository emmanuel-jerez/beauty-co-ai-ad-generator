import type { NoveltyEvidence, NoveltyOutcome } from "~/schemas/novelty";

import type {
  NoveltyComparisonFailure,
  NoveltyPolicyDecision,
  NoveltyPolicyInput,
} from "./novelty.types";

const EVIDENCE_NOTE_LIMIT = 20;
const EVIDENCE_NOTE_LENGTH_LIMIT = 1_000;

export function evaluateNoveltyPolicy(
  input: NoveltyPolicyInput,
): NoveltyPolicyDecision {
  const failures = collectFailures(input);
  const semanticDuplicate = input.nearestMatches.some(
    (match) =>
      Number.isFinite(match.distance) &&
      match.distance <= input.policy.novelty.semanticDistanceThreshold,
  );
  const exactCopyDuplicate =
    input.exactCopy.status === "available" &&
    input.exactCopy.comparisons.some((comparison) => comparison.matched);
  const judgeDuplicate =
    input.judge.status === "available" && input.judge.verdict === "similar";
  const duplicateDetected =
    semanticDuplicate || exactCopyDuplicate || judgeDuplicate;

  const notes = [
    ...(input.provenanceNotes ?? []),
    ...(input.structuredFeatureMatches.length === 0
      ? []
      : [
          `structured_feature_matches:${[...input.structuredFeatureMatches]
            .sort()
            .join(",")}`,
        ]),
    ...(semanticDuplicate ? ["semantic_threshold_match"] : []),
    ...(exactCopyDuplicate ? ["exact_copy_match"] : []),
    ...(judgeDuplicate ? ["judge_similarity_match"] : []),
  ];

  let outcome: NoveltyOutcome;
  if (failures.length > 0) {
    outcome = "failed_unknown";
    notes.push(...failures.map((failure) => `failure:${failure}`));
  } else if (duplicateDetected || input.reservation === "conflict") {
    outcome = "no_acceptable_candidate";
    if (input.reservation === "conflict") notes.push("reservation_conflict");
  } else if (!qualityPasses(input)) {
    outcome = "no_acceptable_candidate";
    notes.push(...qualityFailureNotes(input));
  } else {
    outcome = "novel";
  }

  return {
    outcome,
    duplicateDetected,
    accepted: outcome === "novel",
    evidence: {
      nearestMatches: validEvidenceMatches(input),
      exactCopyComparisons:
        input.exactCopy.status === "available"
          ? [...input.exactCopy.comparisons]
          : [],
      notes: boundedNotes(notes),
    },
  };
}

function collectFailures(
  input: NoveltyPolicyInput,
): NoveltyComparisonFailure[] {
  const failures = [...(input.failures ?? [])];
  if (input.exactCopy.status === "unavailable") {
    failures.push(input.exactCopy.failure);
  }
  if (input.judge.status === "unavailable") {
    failures.push(input.judge.failure);
  }
  if (input.quality.status === "unavailable") {
    failures.push(input.quality.failure);
  }
  if (input.reservation === "unavailable") {
    failures.push("reservation_unavailable");
  }

  if (input.stage === "candidate_direction") {
    if (input.exactCopy.status !== "not_applicable") {
      failures.push("exact_copy_cohort_unavailable");
    }
    if (input.quality.status !== "not_applicable") {
      failures.push("quality_evaluation_inconsistent");
    }
    if (
      !["won", "already_held", "conflict", "unavailable"].includes(
        input.reservation,
      )
    ) {
      failures.push("reservation_unavailable");
    }
  } else {
    if (input.exactCopy.status === "not_applicable") {
      failures.push("exact_copy_cohort_unavailable");
    }
    if (input.quality.status === "not_applicable") {
      failures.push("quality_evaluation_unavailable");
    }
    if (input.reservation === "not_applicable") {
      failures.push("reservation_unavailable");
    }
  }

  return [...new Set(failures)];
}

function qualityPasses(input: NoveltyPolicyInput): boolean {
  if (input.stage === "candidate_direction") return true;
  if (input.quality.status !== "available") return false;
  const evaluation = input.quality.evaluation;
  return (
    evaluation.qualityScore >= input.policy.quality.minimumQualityScore &&
    evaluation.qualityFloorPassed &&
    evaluation.brandSafetyPassed &&
    evaluation.claimsCompliancePassed
  );
}

function qualityFailureNotes(input: NoveltyPolicyInput): string[] {
  if (input.quality.status !== "available") {
    return ["quality_evaluation_unavailable"];
  }
  const evaluation = input.quality.evaluation;
  return [
    ...(evaluation.qualityScore < input.policy.quality.minimumQualityScore ||
    !evaluation.qualityFloorPassed
      ? ["quality_floor_not_met"]
      : []),
    ...(!evaluation.brandSafetyPassed ? ["brand_safety_not_met"] : []),
    ...(!evaluation.claimsCompliancePassed
      ? ["claims_compliance_not_met"]
      : []),
  ];
}

function validEvidenceMatches(
  input: NoveltyPolicyInput,
): NoveltyEvidence["nearestMatches"] {
  return input.nearestMatches.filter(
    (match) =>
      Number.isFinite(match.distance) &&
      match.distance >= 0 &&
      match.distance <= 2,
  );
}

function boundedNotes(notes: readonly string[]): string[] {
  return [...new Set(notes)]
    .map((note) => note.trim().slice(0, EVIDENCE_NOTE_LENGTH_LIMIT))
    .filter((note) => note.length > 0)
    .slice(0, EVIDENCE_NOTE_LIMIT);
}
