import { beforeEach, describe, expect, it, vi } from "vitest";

import { clerkContinuationIdentitySchema } from "~/schemas/clerk-identity";
import { generationWorkflowIdSchema } from "~/schemas/generation";
import { outboxEventIdSchema } from "~/schemas/outbox";

const mocks = vi.hoisted(() => {
  class AuthorizationDeniedError extends Error {}
  return {
    AuthorizationDeniedError,
    authorize: vi.fn(),
    lifecycle: vi.fn(),
    kernel: vi.fn(),
    cancel: vi.fn(),
  };
});

vi.mock("workflow", () => ({
  getWorkflowMetadata: () => ({ workflowRunId: "wrun_generation_test" }),
}));
vi.mock("~/lib/workflows/background-authorization.server", () => ({
  authorizeBackgroundContinuation: mocks.authorize,
  BackgroundAuthorizationDeniedError: mocks.AuthorizationDeniedError,
}));
vi.mock("~/lib/db/client.server", () => ({ getDatabase: () => ({}) }));
vi.mock("~/lib/generation/lifecycle.server", () => ({
  applyGenerationLaunchEvent: mocks.lifecycle,
}));
vi.mock("~/lib/generation/kernel.server", () => ({
  runGenerationKernel: mocks.kernel,
}));
vi.mock("~/lib/storage/blob.server", () => ({
  createBlobGateway: () => ({}),
}));
vi.mock("~/lib/storage/storage-env.server", () => ({
  getBlobOidcCredentials: () => ({}),
}));
vi.mock("~/lib/generation/generation-env.server", () => ({
  getExactCopyKeyResolver: () => ({}),
}));
vi.mock("~/lib/workflows/workflow-sdk.server", () => ({
  cancelDurableWorkflow: mocks.cancel,
}));

import { generationWorkflow } from "../../../workflows/generation";

const input = {
  workflowId: generationWorkflowIdSchema.parse(
    "00000000-0000-4000-8000-000000000001",
  ),
  launchEventId: outboxEventIdSchema.parse(
    "00000000-0000-4000-8000-000000000002",
  ),
  continuation: clerkContinuationIdentitySchema.parse({
    clerkUserId: "user_generation_test",
    clerkSessionId: "sess_generation_test",
  }),
} as const;

function transition(kind: string): object {
  return { kind, nextState: {}, cancelSdkRunIdsAfterCommit: [] };
}

describe("generation durable workflow authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.lifecycle.mockResolvedValue(transition("claim-execution"));
    mocks.authorize.mockResolvedValue(undefined);
    mocks.kernel.mockResolvedValue({
      status: "completed",
      outputId: "00000000-0000-4000-8000-000000000003",
    });
  });

  it("publishes completion only after a fresh terminal authorization", async () => {
    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "completed",
      outputId: "00000000-0000-4000-8000-000000000003",
    });
    expect(mocks.authorize).toHaveBeenCalledTimes(2);
    expect(mocks.lifecycle).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({
        event: {
          type: "complete-successfully",
          sdkRunId: "wrun_generation_test",
        },
      }),
    );
  });

  it("runs one persisted provider-operation chunk at a time", async () => {
    mocks.kernel
      .mockResolvedValueOnce({ status: "continue" })
      .mockResolvedValueOnce({
        status: "completed",
        outputId: "00000000-0000-4000-8000-000000000003",
      });

    await expect(generationWorkflow(input)).resolves.toMatchObject({
      status: "completed",
    });
    expect(mocks.kernel).toHaveBeenCalledTimes(2);
    expect(mocks.lifecycle).toHaveBeenCalledTimes(4);
    expect(mocks.kernel).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ maximumProviderOperations: 1 }),
    );
    expect(mocks.kernel).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ maximumProviderOperations: 1 }),
    );
  });

  it.each(["suppress-after-cancellation", "suppress-after-terminal"])(
    "rechecks execution ownership before a continuation chunk: %s",
    async (suppression) => {
      mocks.kernel.mockResolvedValueOnce({ status: "continue" });
      mocks.lifecycle
        .mockResolvedValueOnce(transition("claim-execution"))
        .mockResolvedValueOnce(transition(suppression));

      await expect(generationWorkflow(input)).resolves.toEqual({
        status: "suppressed",
      });
      expect(mocks.kernel).toHaveBeenCalledTimes(1);
      expect(mocks.authorize).toHaveBeenCalledTimes(1);
      expect(mocks.lifecycle).toHaveBeenCalledTimes(2);
    },
  );

  it("terminalizes an authored-safe denial without provider work", async () => {
    mocks.authorize.mockRejectedValueOnce(
      new mocks.AuthorizationDeniedError("denied"),
    );

    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "failed",
      failureCode: "authorization_denied",
    });
    expect(mocks.kernel).not.toHaveBeenCalled();
    expect(mocks.lifecycle).toHaveBeenNthCalledWith(
      1,
      {},
      expect.objectContaining({
        event: { type: "claim-execution", sdkRunId: "wrun_generation_test" },
      }),
    );
    expect(mocks.lifecycle).toHaveBeenNthCalledWith(
      3,
      {},
      expect.objectContaining({
        event: { type: "fail-execution", sdkRunId: "wrun_generation_test" },
        failureCode: "authorization_denied",
      }),
    );
  });

  it("terminalizes temporary authorization retry exhaustion after ownership", async () => {
    mocks.authorize.mockRejectedValueOnce(new Error("temporarily unavailable"));

    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "failed",
      failureCode: "generation_retry_exhausted",
    });
    expect(mocks.lifecycle).toHaveBeenCalledTimes(3);
    expect(mocks.kernel).not.toHaveBeenCalled();
  });

  it("claim-or-resume terminalization repairs an exhausted initial claim", async () => {
    mocks.lifecycle.mockRejectedValueOnce(new Error("claim retries exhausted"));

    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "failed",
      failureCode: "generation_retry_exhausted",
    });
    expect(mocks.kernel).not.toHaveBeenCalled();
    expect(mocks.lifecycle).toHaveBeenCalledTimes(3);
    expect(mocks.lifecycle).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({
        event: { type: "fail-execution", sdkRunId: "wrun_generation_test" },
        failureCode: "generation_retry_exhausted",
      }),
    );
  });

  it("does not publish completion when terminal recording loses authorization", async () => {
    mocks.authorize
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new mocks.AuthorizationDeniedError("denied"));

    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "failed",
      failureCode: "authorization_denied",
    });
    expect(mocks.kernel).toHaveBeenCalledTimes(1);
    expect(mocks.lifecycle).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({
        event: { type: "fail-execution", sdkRunId: "wrun_generation_test" },
        failureCode: "authorization_denied",
      }),
    );
  });

  it("terminalizes temporary authorization exhaustion before completion", async () => {
    mocks.authorize
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("temporarily unavailable"));

    await expect(generationWorkflow(input)).resolves.toEqual({
      status: "failed",
      failureCode: "generation_retry_exhausted",
    });
    expect(mocks.kernel).toHaveBeenCalledTimes(1);
    expect(mocks.lifecycle).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({
        event: { type: "fail-execution", sdkRunId: "wrun_generation_test" },
        failureCode: "generation_retry_exhausted",
      }),
    );
  });
});
