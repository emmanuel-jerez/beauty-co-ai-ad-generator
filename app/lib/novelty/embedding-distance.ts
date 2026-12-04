import type { EmbeddingDistanceFunction } from "~/schemas/generation-config";

export function calculateEmbeddingDistance(
  distanceFunction: EmbeddingDistanceFunction,
  left: readonly number[],
  right: readonly number[],
): number | undefined {
  if (
    left.length === 0 ||
    left.length !== right.length ||
    !left.every(Number.isFinite) ||
    !right.every(Number.isFinite)
  ) {
    return undefined;
  }

  if (distanceFunction === "l2") {
    let squared = 0;
    for (let index = 0; index < left.length; index += 1) {
      const leftValue = left[index];
      const rightValue = right[index];
      if (leftValue === undefined || rightValue === undefined) return undefined;
      squared += (leftValue - rightValue) ** 2;
    }
    return Math.sqrt(squared);
  }

  let dot = 0;
  let leftSquared = 0;
  let rightSquared = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === undefined || rightValue === undefined) return undefined;
    dot += leftValue * rightValue;
    leftSquared += leftValue ** 2;
    rightSquared += rightValue ** 2;
  }

  if (distanceFunction === "inner_product") {
    return 1 - dot;
  }

  if (leftSquared === 0 || rightSquared === 0) return undefined;
  return 1 - dot / Math.sqrt(leftSquared * rightSquared);
}

export function isValidEmbedding(
  embedding: readonly number[],
  dimensions: number,
  distanceFunction: EmbeddingDistanceFunction,
): boolean {
  if (
    embedding.length !== dimensions ||
    !embedding.every(Number.isFinite) ||
    embedding.length === 0
  ) {
    return false;
  }
  if (distanceFunction === "l2") return true;
  return embedding.some((value) => value !== 0);
}
