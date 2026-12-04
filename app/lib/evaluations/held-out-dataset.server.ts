import type { AccessAuthContext } from "~/lib/auth/auth.types";

import type { EvaluationDatasetAdapter } from "./evaluation-harness.server";
import { EvaluationDatasetMismatchError } from "./evaluation-errors.server";
import {
  evaluationDatasetSchema,
  type EvaluationDatasetReference,
} from "./evaluation.types";

/**
 * Implementations read an approved private store and must reauthorize `auth`
 * against the requested object. The repository never supplies a filesystem
 * path or a public URL for held-out Beauty Co. content.
 */
export interface HeldOutDatasetStore {
  readAuthorized(input: {
    readonly auth: AccessAuthContext;
    readonly reference: EvaluationDatasetReference;
  }): Promise<unknown>;
}

export function createHeldOutDatasetAdapter(
  store: HeldOutDatasetStore,
): EvaluationDatasetAdapter {
  return {
    async load(input) {
      const dataset = evaluationDatasetSchema.parse(
        await store.readAuthorized(input),
      );
      if (
        dataset.manifest.kind !== "held_out" ||
        dataset.manifest.labelProvenance !== "human"
      ) {
        throw new EvaluationDatasetMismatchError({
          message:
            "The private evaluation adapter requires a human-labeled held-out dataset.",
        });
      }
      return dataset;
    },
  };
}
