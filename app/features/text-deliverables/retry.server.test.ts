import { beforeEach, describe, expect, it, vi } from "vitest";

import { generationWorkflowIdSchema } from "~/schemas/generation";
import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "~/schemas/generation-config";

import type { RetryWorkflowSnapshot } from "./retry-policy";
import {
  retryTextDeliverableGenerationWithDependencies,
  type TextDeliverableRetryDependencies,
} from "./retry.server";

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);

const workflow: RetryWorkflowSnapshot = {
  id: workflowId,
  status: "failed",
  deliverableKind: "advertorial",
  productId: productIdSchema.parse("22222222-2222-4222-8222-222222222222"),
  audienceId: audienceIdSchema.parse("33333333-3333-4333-8333-333333333333"),
  funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
  briefContext: {
    deliverableKind: "advertorial",
    angle: "The barrier story",
    supportingClaims: [],
    restrictions: [],
  },
};

const committed = {
  workflowId: generationWorkflowIdSchema.parse(
    "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  ),
  launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
};

function dependencies(
  overrides: Partial<TextDeliverableRetryDependencies> = {},
): TextDeliverableRetryDependencies & {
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
            kind: "pasted_text",
            purpose: "supporting_material",
            selectionMethod: "exact",
            assetId: null,
            pastedText: "Notes.",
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

describe("retryTextDeliverableGenerationWithDependencies", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("recommits the persisted truth, then records append-only lineage", async () => {
    const deps = dependencies();
    const result = await retryTextDeliverableGenerationWithDependencies(
      "advertorial",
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
            kind: "pasted_text",
            text: "Notes.",
            purpose: "supporting_material",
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
      retryTextDeliverableGenerationWithDependencies(
        "advertorial",
        workflowId,
        deps,
      ),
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
      retryTextDeliverableGenerationWithDependencies(
        "advertorial",
        workflowId,
        deps,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(deps.commitSpy).not.toHaveBeenCalled();
    expect(deps.lineageSpy).not.toHaveBeenCalled();
  });
});
