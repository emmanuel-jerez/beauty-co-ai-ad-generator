import { describe, expect, it } from "vitest";

import {
  generationAttemptIdSchema,
  generationCandidateDirectionSchema,
  generationEvaluationSchema,
} from "~/schemas/generation";

import {
  rememberPriorAttemptEvidence,
  snapshotPriorAttemptEvidence,
  type PriorAttemptEvidence,
} from "./retry-evidence";

describe("active-cycle retry evidence", () => {
  it("gives a deterministic retry the earlier direction and safe rejection facts", () => {
    const prior: PriorAttemptEvidence[] = [];
    const direction = generationCandidateDirectionSchema.parse({
      summary: "Repeat the same deterministic direction",
      keyElements: ["same-hook"],
    });
    rememberPriorAttemptEvidence(prior, {
      id: generationAttemptIdSchema.parse(
        "00000000-0000-4000-8000-000000000001",
      ),
      candidateDirection: direction,
      evaluation: generationEvaluationSchema.parse({
        qualityScore: 0.1,
        qualityFloorPassed: false,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      }),
    });

    const issuedRequestEvidence = snapshotPriorAttemptEvidence(prior);
    expect(issuedRequestEvidence).toMatchObject([
      {
        candidateDirection: {
          summary: "Repeat the same deterministic direction",
          keyElements: ["same-hook"],
        },
        evaluation: { qualityFloorPassed: false, qualityScore: 0.1 },
      },
    ]);

    rememberPriorAttemptEvidence(prior, {
      id: generationAttemptIdSchema.parse(
        "00000000-0000-4000-8000-000000000002",
      ),
      candidateDirection: direction,
      evaluation: null,
    });
    expect(issuedRequestEvidence).toHaveLength(1);
    expect(prior).toHaveLength(2);
    const first = prior[0];
    if (first === undefined) throw new Error("expected prior attempt evidence");
    rememberPriorAttemptEvidence(prior, {
      id: first.attemptId,
      candidateDirection: direction,
      evaluation: null,
    });
    expect(prior).toHaveLength(2);
  });
});
