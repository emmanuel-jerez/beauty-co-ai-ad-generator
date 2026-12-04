import { hasAnyAccessScope } from "~/lib/auth/access-scopes";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { AppAccessScope } from "~/schemas/access";

import { evaluateDataset } from "./evaluate-dataset";
import {
  EvaluationAuthorizationError,
  EvaluationDatasetMismatchError,
} from "./evaluation-errors.server";
import {
  evaluationDatasetReferenceSchema,
  type EvaluationDatasetReference,
  type EvaluationReport,
} from "./evaluation.types";

const EVALUATION_ACCESS_SCOPES: readonly AppAccessScope[] = [
  "admin",
  "reviewer",
];

/**
 * A held-out adapter owns the private storage mechanism and receives the
 * request's verified auth context. Its return value is untrusted and parsed by
 * the harness before evaluation.
 */
export interface EvaluationDatasetAdapter {
  load(input: {
    readonly auth: AccessAuthContext;
    readonly reference: EvaluationDatasetReference;
  }): Promise<unknown>;
}

/** Results omit creative text but retain aggregate metrics and safe case labels. */
export interface EvaluationResultAdapter {
  save(input: {
    readonly auth: AccessAuthContext;
    readonly report: EvaluationReport;
  }): Promise<void>;
}

export interface EvaluationHarness {
  run(input: {
    readonly auth: AccessAuthContext;
    readonly reference: EvaluationDatasetReference;
  }): Promise<EvaluationReport>;
}

/**
 * Keeps private datasets behind server-side scope checks while letting storage
 * and result persistence remain deployment-specific adapters.
 */
export function createEvaluationHarness(input: {
  readonly datasets: EvaluationDatasetAdapter;
  readonly results: EvaluationResultAdapter;
}): EvaluationHarness {
  return {
    async run(request) {
      assertEvaluationAuthorized(request.auth);
      const reference = evaluationDatasetReferenceSchema.parse(
        request.reference,
      );
      const rawDataset = await input.datasets.load({
        auth: request.auth,
        reference,
      });
      const report = evaluateDataset(rawDataset);
      if (
        report.manifest.datasetId !== reference.datasetId ||
        report.manifest.datasetVersion !== reference.datasetVersion
      ) {
        throw new EvaluationDatasetMismatchError({
          message:
            "The loaded evaluation dataset does not match the requested version.",
        });
      }
      await input.results.save({ auth: request.auth, report });
      return report;
    },
  };
}

function assertEvaluationAuthorized(auth: AccessAuthContext): void {
  if (hasAnyAccessScope(auth.scopes, EVALUATION_ACCESS_SCOPES)) return;
  throw new EvaluationAuthorizationError({
    message:
      "This account is not authorized to run private evaluation datasets.",
  });
}
