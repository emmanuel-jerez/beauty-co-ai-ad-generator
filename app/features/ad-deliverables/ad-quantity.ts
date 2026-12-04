import { GENERATION_MAX_ITEMS_PER_REQUEST } from "~/schemas/generation";
import { generationPolicyConfigSchema } from "~/schemas/generation-config";

/**
 * How many items one TOF/BOF request may ask for right now. Product brief
 * §27.9 leaves the real number unresolved, so it is configuration — the single
 * active generation policy's ceiling — never a literal, and never above the
 * shared schema's capability ceiling.
 *
 * This informs the request form; it is not the enforcement. Without exactly
 * one valid active policy the form shows the capability ceiling, and the
 * shared commit boundary refuses the request against the same policy row.
 */
export function adQuantityCeiling(
  activePolicyConfigs: readonly unknown[],
): number {
  if (activePolicyConfigs.length !== 1) return GENERATION_MAX_ITEMS_PER_REQUEST;
  const policy = generationPolicyConfigSchema.safeParse(activePolicyConfigs[0]);
  if (!policy.success) return GENERATION_MAX_ITEMS_PER_REQUEST;
  return Math.min(
    policy.data.quantity.maximumItemsPerRequest,
    GENERATION_MAX_ITEMS_PER_REQUEST,
  );
}
