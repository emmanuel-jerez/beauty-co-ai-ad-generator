import { describe, expect, it } from "vitest";

import type { GenerationBriefContext } from "~/schemas/generation";
import { generationWorkflowIdSchema } from "~/schemas/generation";
import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "~/schemas/generation-config";

import {
  buildAdRetrySubmission,
  decideAdRetry,
  type AdRetrySourceSnapshot,
  type AdRetryWorkflowSnapshot,
} from "./ad-retry-policy";

const tofBrief: GenerationBriefContext = {
  deliverableKind: "tof_ad",
  outputMode: "image_and_copy",
  quantity: 2,
  placements: [{ name: "Meta feed", aspectRatio: "4:5" }],
  callToAction: "Shop now",
  requiredBadges: ["Dermatologist reviewed"],
  requiredClaims: [],
  prohibitedClaims: ["Cures eczema"],
};

function workflow(
  overrides: Partial<AdRetryWorkflowSnapshot> = {},
): AdRetryWorkflowSnapshot {
  return {
    id: generationWorkflowIdSchema.parse(
      "11111111-1111-4111-8111-111111111111",
    ),
    status: "failed",
    deliverableKind: "tof_ad",
    productId: productIdSchema.parse("22222222-2222-4222-8222-222222222222"),
    audienceId: audienceIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    funnelId: funnelIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    briefContext: tofBrief,
    ...overrides,
  };
}

const productVisual: AdRetrySourceSnapshot = {
  kind: "library_reference",
  purpose: "product_visual",
  selectionMethod: "exact",
  assetId: "55555555-5555-4555-8555-555555555555",
  pastedText: null,
};

const pastedSource: AdRetrySourceSnapshot = {
  kind: "pasted_text",
  purpose: "benchmark_reference",
  selectionMethod: "exact",
  assetId: null,
  pastedText: "Competitor hook notes.",
};

const workflowInputSource: AdRetrySourceSnapshot = {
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

describe("ad retry policy", () => {
  it("permits retrying failed and cancelled runs only", () => {
    expect(decideAdRetry("tof_ad", workflow(), [productVisual])).toEqual({
      eligible: true,
    });
    expect(
      decideAdRetry("tof_ad", workflow({ status: "cancelled" }), []),
    ).toEqual({ eligible: true });
    const activeStatuses: AdRetryWorkflowSnapshot["status"][] = [
      "queued",
      "running",
      "cancel-requested",
      "completed",
    ];
    for (const status of activeStatuses) {
      const decision = decideAdRetry("tof_ad", workflow({ status }), []);
      expect(decision.eligible).toBe(false);
      if (!decision.eligible) expect(decision.reason).toBe("not_terminal");
    }
  });

  it("fails closed when the stored brief does not match the ad kind", () => {
    const otherAd = decideAdRetry("bof_ad", workflow(), []);
    expect(otherAd.eligible).toBe(false);
    if (!otherAd.eligible) expect(otherAd.reason).toBe("brief_invalid");

    const corrupted = decideAdRetry(
      "tof_ad",
      {
        status: "failed",
        deliverableKind: "tof_ad",
        briefContext: { deliverableKind: "tof_ad", quantity: 0 },
      },
      [],
    );
    expect(corrupted.eligible).toBe(false);
    if (!corrupted.eligible) expect(corrupted.reason).toBe("brief_invalid");
  });

  it("refuses to retry a run that consumed a single-use temporary upload", async () => {
    const decision = decideAdRetry("tof_ad", workflow(), [
      productVisual,
      workflowInputSource,
    ]);
    expect(decision.eligible).toBe(false);
    if (!decision.eligible) {
      expect(decision.reason).toBe("temporary_upload_consumed");
    }
    const refused = await retryConflict(() =>
      buildAdRetrySubmission("tof_ad", workflow(), [workflowInputSource]),
    );
    expect(refused.status).toBe(409);
    expect(refused.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("rebuilds the exact submission with provenance-faithful selections", () => {
    const submission = buildAdRetrySubmission("tof_ad", workflow(), [
      { ...productVisual, selectionMethod: "semantic_search" },
      pastedSource,
    ]);
    expect(submission.productId).toBe(workflow().productId);
    expect(submission.briefContext).toEqual(tofBrief);
    expect(submission.sources).toEqual([
      {
        kind: "library_reference",
        assetId: productVisual.assetId,
        purpose: "product_visual",
        selectionMethod: "semantic_search",
      },
      {
        kind: "pasted_text",
        text: "Competitor hook notes.",
        purpose: "benchmark_reference",
      },
    ]);
  });

  it("refuses a source row whose persisted identity is incomplete", async () => {
    const missingAsset = await retryConflict(() =>
      buildAdRetrySubmission("tof_ad", workflow(), [
        { ...productVisual, assetId: null },
      ]),
    );
    expect(missingAsset.status).toBe(409);
    const missingText = await retryConflict(() =>
      buildAdRetrySubmission("tof_ad", workflow(), [
        { ...pastedSource, pastedText: null },
      ]),
    );
    expect(missingText.status).toBe(409);
  });

  it("refuses an ineligible run with an authored 409", async () => {
    const refused = await retryConflict(() =>
      buildAdRetrySubmission("tof_ad", workflow({ status: "completed" }), []),
    );
    expect(refused.status).toBe(409);
    expect(await refused.text()).toBe(
      "Only a failed or cancelled run can be retried.",
    );
  });
});
