import { describe, expect, it } from "vitest";

import type { GenerationBriefContext } from "~/schemas/generation";
import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "~/schemas/generation-config";
import { generationWorkflowIdSchema } from "~/schemas/generation";

import {
  buildTextDeliverableRetrySubmission,
  decideTextDeliverableRetry,
  type RetrySourceSnapshot,
  type RetryWorkflowSnapshot,
} from "./retry-policy";

const advertorialBrief: GenerationBriefContext = {
  deliverableKind: "advertorial",
  angle: "The barrier story",
  supportingClaims: ["Supports the skin barrier"],
  restrictions: ["No medical outcomes"],
};

function workflow(
  overrides: Partial<RetryWorkflowSnapshot> = {},
): RetryWorkflowSnapshot {
  return {
    id: generationWorkflowIdSchema.parse(
      "11111111-1111-4111-8111-111111111111",
    ),
    status: "failed",
    deliverableKind: "advertorial",
    productId: productIdSchema.parse("22222222-2222-4222-8222-222222222222"),
    audienceId: audienceIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    funnelId: funnelIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    briefContext: advertorialBrief,
    ...overrides,
  };
}

const librarySource: RetrySourceSnapshot = {
  kind: "library_reference",
  purpose: "benchmark_reference",
  selectionMethod: "semantic_search",
  assetId: "55555555-5555-4555-8555-555555555555",
  pastedText: null,
};

const pastedSource: RetrySourceSnapshot = {
  kind: "pasted_text",
  purpose: "supporting_material",
  selectionMethod: "exact",
  assetId: null,
  pastedText: "Competitor angle notes.",
};

const workflowInputSource: RetrySourceSnapshot = {
  kind: "workflow_input",
  purpose: "product_visual",
  selectionMethod: "exact",
  assetId: "66666666-6666-4666-8666-666666666666",
  pastedText: null,
};

async function retryConflict(run: () => unknown): Promise<Response> {
  try {
    run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Response);
    if (error instanceof Response) return error;
    throw error;
  }
  throw new Error("expected the retry build to refuse");
}

describe("text-deliverable retry policy", () => {
  it("permits retrying failed and cancelled runs only", () => {
    expect(
      decideTextDeliverableRetry("advertorial", workflow(), [librarySource]),
    ).toEqual({ eligible: true });
    expect(
      decideTextDeliverableRetry(
        "advertorial",
        workflow({ status: "cancelled" }),
        [],
      ),
    ).toEqual({ eligible: true });
    const activeStatuses: RetryWorkflowSnapshot["status"][] = [
      "queued",
      "running",
      "cancel-requested",
      "completed",
    ];
    for (const status of activeStatuses) {
      const decision = decideTextDeliverableRetry(
        "advertorial",
        workflow({ status }),
        [],
      );
      expect(decision.eligible).toBe(false);
      if (!decision.eligible) expect(decision.reason).toBe("not_terminal");
    }
  });

  it("fails closed when the stored brief does not match the deliverable", () => {
    const wrongKind = decideTextDeliverableRetry(
      "creator_brief",
      workflow(),
      [],
    );
    expect(wrongKind.eligible).toBe(false);
    if (!wrongKind.eligible) expect(wrongKind.reason).toBe("brief_invalid");

    const corrupted = decideTextDeliverableRetry(
      "advertorial",
      {
        status: "failed",
        deliverableKind: "advertorial",
        briefContext: { deliverableKind: "advertorial" },
      },
      [],
    );
    expect(corrupted.eligible).toBe(false);
    if (!corrupted.eligible) expect(corrupted.reason).toBe("brief_invalid");
  });

  it("refuses to retry a run that consumed a single-use temporary upload", async () => {
    const decision = decideTextDeliverableRetry("advertorial", workflow(), [
      librarySource,
      workflowInputSource,
    ]);
    expect(decision.eligible).toBe(false);
    if (!decision.eligible) {
      expect(decision.reason).toBe("temporary_upload_consumed");
    }
    const refused = await retryConflict(() =>
      buildTextDeliverableRetrySubmission("advertorial", workflow(), [
        workflowInputSource,
      ]),
    );
    expect(refused.status).toBe(409);
    expect(refused.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("rebuilds the exact submission with provenance-faithful selections", () => {
    const submission = buildTextDeliverableRetrySubmission(
      "advertorial",
      workflow(),
      [librarySource, pastedSource],
    );
    expect(submission.productId).toBe(workflow().productId);
    expect(submission.briefContext).toEqual(advertorialBrief);
    expect(submission.sources).toEqual([
      {
        kind: "library_reference",
        assetId: librarySource.assetId,
        purpose: "benchmark_reference",
        selectionMethod: "semantic_search",
      },
      {
        kind: "pasted_text",
        text: "Competitor angle notes.",
        purpose: "supporting_material",
      },
    ]);
  });

  it("refuses a source row whose persisted identity is incomplete", async () => {
    const missingAsset = await retryConflict(() =>
      buildTextDeliverableRetrySubmission("advertorial", workflow(), [
        { ...librarySource, assetId: null },
      ]),
    );
    expect(missingAsset.status).toBe(409);
    const missingText = await retryConflict(() =>
      buildTextDeliverableRetrySubmission("advertorial", workflow(), [
        { ...pastedSource, pastedText: null },
      ]),
    );
    expect(missingText.status).toBe(409);
  });

  it("refuses an ineligible run with an authored 409", async () => {
    const refused = await retryConflict(() =>
      buildTextDeliverableRetrySubmission(
        "advertorial",
        workflow({ status: "completed" }),
        [],
      ),
    );
    expect(refused.status).toBe(409);
    expect(await refused.text()).toBe(
      "Only a failed or cancelled run can be retried.",
    );
  });
});
