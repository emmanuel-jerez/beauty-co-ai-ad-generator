import { describe, expect, it } from "vitest";

import {
  calculateEmbeddingDistance,
  isValidEmbedding,
} from "./embedding-distance";

describe("embedding distance", () => {
  it("calculates each configured exact-search distance", () => {
    expect(calculateEmbeddingDistance("cosine", [1, 0], [0, 1])).toBeCloseTo(1);
    expect(calculateEmbeddingDistance("l2", [1, 0], [0, 1])).toBeCloseTo(
      Math.sqrt(2),
    );
    expect(
      calculateEmbeddingDistance("inner_product", [1, 0], [0.75, 0]),
    ).toBeCloseTo(0.25);
  });

  it("refuses malformed and zero-norm measurements", () => {
    expect(calculateEmbeddingDistance("cosine", [1], [1, 0])).toBeUndefined();
    expect(
      calculateEmbeddingDistance("cosine", [Number.NaN], [1]),
    ).toBeUndefined();
    expect(isValidEmbedding([0, 0], 2, "cosine")).toBe(false);
    expect(isValidEmbedding([0, 0], 2, "l2")).toBe(true);
    expect(isValidEmbedding([1], 2, "l2")).toBe(false);
  });
});
