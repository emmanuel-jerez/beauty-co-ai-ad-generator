import { beforeEach, describe, expect, it, vi } from "vitest";

import { generationWorkflowIdSchema } from "~/schemas/generation";
import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "~/schemas/generation-config";

import type { AdRetryWorkflowSnapshot } from "./ad-retry-policy";
import {
  retryAdGenerationWithDependencies,
  type AdRetryDependencies,
} from "./ad-retry.server";

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);

const workflow: AdRetryWorkflowSnapshot = {
  id: workflowId,
  status: "failed",
  deliverableKind: "bof_ad",
  productId: productIdSchema.parse("22222222-2222-4222-8222-222222222222"),
  audienceId: audienceIdSchema.parse("33333333-3333-4333-8333-333333333333"),
  funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
  briefContext: {
    deliverableKind: "bof_ad",
    outputMode: "copy_only",
    quantity: 1,
    placements: [{ name: "Square", aspectRatio: "1:1" }],
    callToAction: "Buy the bundle",
    requiredBadges: [],
    requiredClaims: [],
    prohibitedClaims: [],
  },
};

const committed = {
  workflowId: generationWorkflowIdSchema.parse(
    "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  ),
  launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
};

function dependencies(
  overrides: Partial<AdRetryDependencies> = {},
): AdRetryDependencies & {
  readonly commitSpy: ReturnType<typeof vi.fn>;
  readonly lineageSpy: ReturnType<typeof vi.fn>;
} {
  const commitSpy = vi.fn().mockResolvedValue(committed);
  const lineageSpy = vi.fn().mockResolvedValue(undefined);
  return {
    loadSnapshot: () =>
      Promise.resolve({
        workflow,
        sources: [
          {
            kind: "library_reference",
            purpose: "product_visual",
            selectionMethod: "exact",
            assetId: "66666666-6666-4666-8666-666666666666",
            pastedText: null,
          },
        ],
      }),
    commit: commitSpy,
    recordRetryLineage: lineageSpy,
    commitSpy,
    lineageSpy,
    ...overrides,
  };
}

describe("retryAdGenerationWithDependencies", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("recommits the persisted truth, then records append-only lineage", async () => {
    const deps = dependencies();
    const result = await retryAdGenerationWithDependencies(
      "bof_ad",
      workflowId,
      deps,
    );
    expect(result).toBe(committed);
    expect(deps.commitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        productId: workflow.productId,
        audienceId: workflow.audienceId,
        funnelId: workflow.funnelId,
        briefContext: workflow.briefContext,
        sources: [
          {
            kind: "library_reference",
            assetId: "66666666-6666-4666-8666-666666666666",
            purpose: "product_visual",
            selectionMethod: "exact",
          },
        ],
      }),
    );
    expect(deps.lineageSpy).toHaveBeenCalledWith(committed);
    expect(deps.commitSpy.mock.invocationCallOrder[0]).toBeLessThan(
      deps.lineageSpy.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("fails closed when the snapshot answers for another workflow", async () => {
    const deps = dependencies({
      loadSnapshot: () =>
        Promise.resolve({
          workflow: {
            ...workflow,
            id: generationWorkflowIdSchema.parse(
              "99999999-9999-4999-8999-999999999999",
            ),
          },
          sources: [],
        }),
    });
    await expect(
      retryAdGenerationWithDependencies("bof_ad", workflowId, deps),
    ).rejects.toMatchObject({ status: 404 });
    expect(deps.commitSpy).not.toHaveBeenCalled();
  });

  it("refuses before committing when the retry policy refuses", async () => {
    const deps = dependencies({
      loadSnapshot: () =>
        Promise.resolve({
          workflow: { ...workflow, status: "completed" },
          sources: [],
        }),
    });
    await expect(
      retryAdGenerationWithDependencies("bof_ad", workflowId, deps),
    ).rejects.toMatchObject({ status: 409 });
    expect(deps.commitSpy).not.toHaveBeenCalled();
    expect(deps.lineageSpy).not.toHaveBeenCalled();
  });
});
