import { hasAnyAccessScope } from "~/lib/auth/access-scopes";
import type { AppAccessScope } from "~/schemas/access";

/**
 * The policy for admitting reference material to the governed Library.
 *
 * Product brief §5 assigns the decision to reviewers and Library governance
 * to administrators. Keeping that matrix in one server-consumed policy value
 * makes it changeable without putting authority in Neon or trusting a hidden
 * browser control (invariant 6).
 */
export const LIBRARY_REVIEW_SCOPES: readonly AppAccessScope[] = [
  "reviewer",
  "admin",
];

export function canReviewLibrary(scopes: readonly AppAccessScope[]): boolean {
  return hasAnyAccessScope(scopes, LIBRARY_REVIEW_SCOPES);
}
