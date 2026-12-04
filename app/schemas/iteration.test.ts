import { describe, expect, it } from "vitest";

import { auditActionSchema, auditMetadataSchema } from "./audit";
import {
  generationIterationSubmissionSchema,
  ITERATION_AUDIT_ACTIONS,
  ITERATION_FEEDBACK_MAX_LENGTH,
  iterationAuditMetadataSchema,
} from "./iteration";

const OUTPUT_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("iteration submissions", () => {
  it("names the parent version and trims the feedback", () => {
    expect(
      generationIterationSubmissionSchema.parse({
        parentOutputId: OUTPUT_ID,
        feedback: "  Lead with the texture, not the price.  ",
      }),
    ).toEqual({
      parentOutputId: OUTPUT_ID,
      feedback: "Lead with the texture, not the price.",
    });
  });

  it("refuses blank or unbounded feedback", () => {
    expect(
      generationIterationSubmissionSchema.safeParse({
        parentOutputId: OUTPUT_ID,
        feedback: "   ",
      }).success,
    ).toBe(false);
    expect(
      generationIterationSubmissionSchema.safeParse({
        parentOutputId: OUTPUT_ID,
        feedback: "x".repeat(ITERATION_FEEDBACK_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
  });

  it("refuses campaign context or ownership beside the feedback", () => {
    // §12: the structured campaign context is preserved unchanged by an
    // iteration, so it is not something the iterate command may rewrite.
    expect(
      generationIterationSubmissionSchema.safeParse({
        parentOutputId: OUTPUT_ID,
        feedback: "Shorter.",
        briefContext: { deliverableKind: "advertorial" },
      }).success,
    ).toBe(false);
  });
});

describe("iteration audit vocabulary", () => {
  it("spells the action in the dotted lowercase namespace beside its siblings", () => {
    expect(
      auditActionSchema.safeParse(ITERATION_AUDIT_ACTIONS.iterated).success,
    ).toBe(true);
    expect(ITERATION_AUDIT_ACTIONS.iterated).toBe(
      "generation.workflow.iterated",
    );
  });

  it("carries identifiers only, inside the safe-metadata rules", () => {
    const metadata = iterationAuditMetadataSchema.parse({
      deliverableKind: "tof_ad",
      parentOutputId: OUTPUT_ID,
      parentWorkflowId: OUTPUT_ID,
      launchEventId: OUTPUT_ID,
    });

    expect(auditMetadataSchema.safeParse(metadata).success).toBe(true);
    expect(
      iterationAuditMetadataSchema.safeParse({
        ...metadata,
        feedback: "Shorter.",
      }).success,
    ).toBe(false);
  });
});
