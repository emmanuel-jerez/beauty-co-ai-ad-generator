import { describe, expect, it } from "vitest";

import { canReviewLibrary, LIBRARY_REVIEW_SCOPES } from "./library-permissions";

describe("Library review permission", () => {
  it("admits reviewers and administrators", () => {
    expect(canReviewLibrary(["reviewer"])).toBe(true);
    expect(canReviewLibrary(["admin"])).toBe(true);
    expect(canReviewLibrary(["creator", "reviewer"])).toBe(true);
  });

  it("does not let a creator decide Library membership", () => {
    expect(canReviewLibrary(["creator"])).toBe(false);
    expect(canReviewLibrary([])).toBe(false);
  });

  it("keeps the policy explicit and separate from the scope vocabulary", () => {
    expect(LIBRARY_REVIEW_SCOPES).toEqual(["reviewer", "admin"]);
  });
});
