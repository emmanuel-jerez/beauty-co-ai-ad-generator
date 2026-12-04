import type {
  GenerationAttemptId,
  GenerationCandidateDirection,
  GenerationEvaluation,
  GenerationOutputContent,
  GenerationOutputId,
  GenerationWorkflowId,
} from "~/schemas/generation";
import type {
  EmbeddingSpace,
  GenerationPolicyConfig,
  GenerationPolicyId,
  ModelRouteKey,
  PromptVersionId,
} from "~/schemas/generation-config";
import type {
  ExactCopyCohortId,
  ExactCopyHashValue,
  GenerationFingerprintId,
  NoveltyDecisionId,
  NoveltyDecisionStage,
  NoveltyEvidence,
  NoveltyOutcome,
  NoveltyReservationId,
} from "~/schemas/novelty";

export interface FingerprintMeasurement {
  readonly embedding: readonly number[];
  readonly space: EmbeddingSpace;
}

export interface NoveltyJudgeResult {
  readonly modelRouteKey: ModelRouteKey;
  readonly promptVersionId: PromptVersionId;
  readonly verdict: "different" | "similar";
}

export type NoveltyComparisonFailure =
  | "embedding_invalid"
  | "embedding_space_incompatible"
  | "exact_copy_evidence_capacity_exceeded"
  | "exact_copy_cohort_unavailable"
  | "exact_copy_registry_empty"
  | "judge_configuration_mismatch"
  | "judge_unavailable"
  | "quality_evaluation_inconsistent"
  | "quality_evaluation_unavailable"
  | "reservation_unavailable"
  | "structured_comparison_unavailable";

export type ExactCopyPolicySignal =
  | { readonly status: "not_applicable" }
  | {
      readonly status: "available";
      readonly comparisons: NoveltyEvidence["exactCopyComparisons"];
    }
  | {
      readonly status: "unavailable";
      readonly failure: NoveltyComparisonFailure;
    };

export type JudgePolicySignal =
  | { readonly status: "not_configured" }
  | { readonly status: "available"; readonly verdict: "different" | "similar" }
  | {
      readonly status: "unavailable";
      readonly failure: NoveltyComparisonFailure;
    };

export type QualityPolicySignal =
  | { readonly status: "not_applicable" }
  | { readonly status: "available"; readonly evaluation: GenerationEvaluation }
  | {
      readonly status: "unavailable";
      readonly failure: NoveltyComparisonFailure;
    };

export type ReservationPolicySignal =
  "not_applicable" | "won" | "already_held" | "conflict" | "unavailable";

export interface NoveltyPolicyInput {
  readonly stage: NoveltyDecisionStage;
  readonly policy: GenerationPolicyConfig;
  readonly nearestMatches: NoveltyEvidence["nearestMatches"];
  readonly exactCopy: ExactCopyPolicySignal;
  readonly judge: JudgePolicySignal;
  readonly quality: QualityPolicySignal;
  readonly reservation: ReservationPolicySignal;
  readonly structuredFeatureMatches: readonly string[];
  readonly failures?: readonly NoveltyComparisonFailure[];
  readonly provenanceNotes?: readonly string[];
}

export interface NoveltyPolicyDecision {
  readonly outcome: NoveltyOutcome;
  readonly duplicateDetected: boolean;
  readonly accepted: boolean;
  readonly evidence: NoveltyEvidence;
}

export interface ExactCopyMaterialFile {
  readonly kind: "image";
  readonly itemIndex: number | null;
  readonly checksumSha256: string;
}

export interface ExactCopyMaterial {
  readonly content: GenerationOutputContent;
  readonly files: readonly ExactCopyMaterialFile[];
}

export interface ExactCopyCohortDescriptor {
  readonly id: ExactCopyCohortId;
  readonly canonicalizerVersion: string;
  readonly hashAlgorithmVersion: string;
  readonly keyVersion: string;
}

export interface PreparedExactCopyHash {
  readonly cohortId: ExactCopyCohortId;
  readonly hashValue: ExactCopyHashValue;
}

export type PreparedExactCopyHashes =
  | {
      readonly status: "available";
      readonly hashes: readonly PreparedExactCopyHash[];
    }
  | {
      readonly status: "unavailable";
      readonly cohortIds: readonly ExactCopyCohortId[];
      readonly failure:
        "exact_copy_cohort_unavailable" | "exact_copy_registry_empty";
    };

export type ExactCopyCanonicalizer = (material: ExactCopyMaterial) => string;
export type ExactCopyHasher = (
  canonicalValue: string,
  key: Uint8Array,
) => ExactCopyHashValue;

export interface ExactCopyImplementationRegistry {
  readonly canonicalizers: ReadonlyMap<string, ExactCopyCanonicalizer>;
  readonly hashers: ReadonlyMap<string, ExactCopyHasher>;
}

export interface ExactCopyKeyResolver {
  resolve(keyVersion: string): Uint8Array | undefined;
}

export interface CandidateDirectionNoveltyInput {
  readonly generationWorkflowId: GenerationWorkflowId;
  readonly generationAttemptId: GenerationAttemptId;
  readonly generationPolicyId: GenerationPolicyId;
  readonly promptVersionId: PromptVersionId;
  readonly fingerprint: FingerprintMeasurement;
  readonly judge?: NoveltyJudgeResult;
  readonly evaluatedAt: Date;
}

export interface OutputNoveltyInput {
  readonly generationWorkflowId: GenerationWorkflowId;
  readonly generationAttemptId: GenerationAttemptId;
  readonly generationOutputId: GenerationOutputId;
  readonly generationPolicyId: GenerationPolicyId;
  readonly fingerprint: FingerprintMeasurement;
  readonly judge?: NoveltyJudgeResult;
  readonly evaluatedAt: Date;
}

export interface PersistedNoveltyResult {
  readonly replayed: boolean;
  readonly decisionId: NoveltyDecisionId;
  readonly outcome: NoveltyOutcome;
  readonly evidence: NoveltyEvidence;
  readonly fingerprintId: GenerationFingerprintId | null;
  readonly reservationId: NoveltyReservationId | null;
}

export interface NoveltyService {
  evaluateCandidateDirection(
    input: CandidateDirectionNoveltyInput,
  ): Promise<PersistedNoveltyResult>;
  evaluateOutput(input: OutputNoveltyInput): Promise<PersistedNoveltyResult>;
}

export interface CandidateAttemptContext {
  readonly candidateDirection: GenerationCandidateDirection;
  readonly evaluation: GenerationEvaluation | null;
}
