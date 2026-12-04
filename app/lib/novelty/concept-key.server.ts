import { createHash } from "node:crypto";

import type { GenerationCandidateDirection } from "~/schemas/generation";
import {
  noveltyConceptKeySchema,
  type NoveltyConceptKey,
} from "~/schemas/novelty";

export const NOVELTY_CONCEPT_KEY_VERSION = "v1";

export function createNoveltyConceptKey(
  direction: GenerationCandidateDirection,
): NoveltyConceptKey {
  const keyElements = direction.keyElements.map(normalizeConceptText).sort();
  const segments = [
    normalizeConceptText(direction.summary),
    normalizeConceptText(direction.angle ?? ""),
    normalizeConceptText(direction.hook ?? ""),
    ...keyElements,
  ];
  const canonical = segments
    .map((segment) => `${Buffer.byteLength(segment, "utf8")}:${segment}`)
    .join("|");
  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return noveltyConceptKeySchema.parse(
    `concept:${NOVELTY_CONCEPT_KEY_VERSION}:${digest}`,
  );
}

export function normalizeConceptText(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en-US")
    .replaceAll(/\s+/gu, " ");
}
