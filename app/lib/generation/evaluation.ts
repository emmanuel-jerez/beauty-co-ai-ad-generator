import type { GenerationEvaluation } from "~/schemas/generation";
import type { GenerationPolicyConfig } from "~/schemas/generation-config";

/** Keep provider judgment fail-closed behind the application-owned floor. */
export function generationEvaluationClearsGate(
  evaluation: GenerationEvaluation,
  policy: GenerationPolicyConfig,
): boolean {
  return (
    evaluation.qualityFloorPassed &&
    evaluation.qualityScore >= policy.quality.minimumQualityScore &&
    evaluation.brandSafetyPassed &&
    evaluation.claimsCompliancePassed
  );
}
