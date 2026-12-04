export const GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES = 64 * 1024;

export interface GenerationRuleAuthority {
  readonly brandRules: readonly string[];
  readonly claimRules: ReadonlyArray<{
    readonly kind: "required" | "prohibited";
    readonly text: string;
  }>;
}

export interface ScopedGenerationClaimRule {
  readonly productId: string | null;
  readonly kind: "required" | "prohibited";
  readonly text: string;
}

export interface GenerationRuleAuthorityBudgetViolation {
  /** NULL represents the global-only authority inherited by any product. */
  readonly productId: string | null;
  readonly utf8Bytes: number;
}

const encoder = new TextEncoder();

/**
 * The largest provider boundary repeats governed rules once as authoritative
 * instructions and once as structured request evidence. Budget that complete
 * representation instead of counting rows or truncating authority.
 */
export function generationRuleAuthorityUtf8Bytes(
  authority: GenerationRuleAuthority,
): number {
  const instructions = `Brand rules:\n${authority.brandRules.join("\n")}\nClaim rules:\n${authority.claimRules
    .map((rule) => `${rule.kind}: ${rule.text}`)
    .join("\n")}`;
  const evidence = JSON.stringify({
    brandRules: authority.brandRules,
    claimRules: authority.claimRules,
  });
  return (
    encoder.encode(instructions).byteLength +
    encoder.encode(evidence).byteLength
  );
}

export function generationRuleAuthorityFitsBudget(
  authority: GenerationRuleAuthority,
  maximumUtf8Bytes = GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES,
): boolean {
  return generationRuleAuthorityUtf8Bytes(authority) <= maximumUtf8Bytes;
}

/**
 * Validate the global rule set and every product-specific superset. The set of
 * product IDs present on active claim rules is sufficient: a product without
 * scoped claims receives exactly the global-only authority checked first.
 */
export function generationRuleAuthorityBudgetViolation(input: {
  readonly brandRules: readonly string[];
  readonly claimRules: readonly ScopedGenerationClaimRule[];
  readonly maximumUtf8Bytes?: number;
}): GenerationRuleAuthorityBudgetViolation | null {
  const productIds = new Set<string | null>([null]);
  for (const rule of input.claimRules) productIds.add(rule.productId);

  for (const productId of productIds) {
    const authority: GenerationRuleAuthority = {
      brandRules: input.brandRules,
      claimRules: input.claimRules
        .filter(
          (rule) => rule.productId === null || rule.productId === productId,
        )
        .map((rule) => ({ kind: rule.kind, text: rule.text })),
    };
    const utf8Bytes = generationRuleAuthorityUtf8Bytes(authority);
    if (
      utf8Bytes >
      (input.maximumUtf8Bytes ?? GENERATION_RULE_AUTHORITY_MAX_UTF8_BYTES)
    ) {
      return { productId, utf8Bytes };
    }
  }
  return null;
}
