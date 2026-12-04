import { describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { configVersionLabelSchema } from "~/schemas/generation-config";

import {
  createEvaluationHarness,
  type EvaluationDatasetAdapter,
  type EvaluationResultAdapter,
} from "./evaluation-harness.server";
import { createHeldOutDatasetAdapter } from "./held-out-dataset.server";
import { syntheticEvaluationDataset } from "./synthetic-dataset";

function auth(scopes: AccessAuthContext["scopes"]): AccessAuthContext {
  return {
    userId: "00000000-0000-4000-8000-000000000005",
    email: "reviewer@example.test",
    displayName: "Evaluation Reviewer",
    scopes,
    clerkUserId: "user_evaluation_test",
    clerkSessionId: "sess_evaluation_test",
  };
}

const reference = {
  datasetId: syntheticEvaluationDataset.manifest.datasetId,
  datasetVersion: syntheticEvaluationDataset.manifest.datasetVersion,
};

describe("access-controlled evaluation harness", () => {
  it("denies a creator before loading or saving private evaluation data", async () => {
    const load = vi.fn<EvaluationDatasetAdapter["load"]>();
    const save = vi.fn<EvaluationResultAdapter["save"]>();
    const harness = createEvaluationHarness({
      datasets: { load },
      results: { save },
    });

    await expect(
      harness.run({ auth: auth(["creator"]), reference }),
    ).rejects.toMatchObject({ _tag: "EvaluationAuthorizationError" });
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects an invalid dataset reference before calling an adapter", async () => {
    const load = vi.fn<EvaluationDatasetAdapter["load"]>();
    const harness = createEvaluationHarness({
      datasets: { load },
      results: { save: vi.fn() },
    });

    await expect(
      harness.run({
        auth: auth(["reviewer"]),
        reference: { ...reference, datasetId: "Private Dataset" },
      }),
    ).rejects.toBeDefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("threads verified reviewer auth through the held-out adapters", async () => {
    const load = vi
      .fn<EvaluationDatasetAdapter["load"]>()
      .mockResolvedValue(syntheticEvaluationDataset);
    const save = vi
      .fn<EvaluationResultAdapter["save"]>()
      .mockResolvedValue(undefined);
    const harness = createEvaluationHarness({
      datasets: { load },
      results: { save },
    });
    const reviewer = auth(["reviewer"]);

    const report = await harness.run({ auth: reviewer, reference });

    expect(load).toHaveBeenCalledWith({ auth: reviewer, reference });
    expect(save).toHaveBeenCalledWith({ auth: reviewer, report });
    expect(report.manifest).toEqual(syntheticEvaluationDataset.manifest);
  });

  it("refuses to save a dataset version other than the one requested", async () => {
    const save = vi.fn<EvaluationResultAdapter["save"]>();
    const harness = createEvaluationHarness({
      datasets: {
        load: vi.fn().mockResolvedValue(syntheticEvaluationDataset),
      },
      results: { save },
    });

    await expect(
      harness.run({
        auth: auth(["admin"]),
        reference: {
          ...reference,
          datasetVersion: configVersionLabelSchema.parse("v2"),
        },
      }),
    ).rejects.toMatchObject({ _tag: "EvaluationDatasetMismatchError" });
    expect(save).not.toHaveBeenCalled();
  });

  it("accepts only human-labeled corpora through the held-out adapter", async () => {
    const readAuthorized = vi.fn().mockResolvedValue({
      ...syntheticEvaluationDataset,
      manifest: {
        ...syntheticEvaluationDataset.manifest,
        kind: "held_out",
        labelProvenance: "human",
      },
    });
    const adapter = createHeldOutDatasetAdapter({ readAuthorized });
    const reviewer = auth(["reviewer"]);

    await expect(
      adapter.load({ auth: reviewer, reference }),
    ).resolves.toMatchObject({
      manifest: { kind: "held_out", labelProvenance: "human" },
    });
    expect(readAuthorized).toHaveBeenCalledWith({ auth: reviewer, reference });
  });
});
