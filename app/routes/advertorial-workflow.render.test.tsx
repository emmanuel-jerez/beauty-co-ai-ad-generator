// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { generationOutputIdSchema } from "~/schemas/generation";
import {
  generationAttemptIdSchema,
  generationWorkflowIdSchema,
} from "~/schemas/generation";
import {
  audienceIdSchema,
  funnelIdSchema,
  modelRouteVersionIdSchema,
  productIdSchema,
  promptVersionIdSchema,
} from "~/schemas/generation-config";
import { outboxEventIdSchema } from "~/schemas/outbox";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  loadGenerationWorkflow: vi.fn(),
  requestGenerationCancellation: vi.fn(),
  retryTextDeliverableGeneration: vi.fn(),
  loadTextDeliverableRetrySnapshot: vi.fn(),
  dispatchImmediateGenerationLaunch: vi.fn(),
  createBlobGateway: vi.fn(),
  getBlobOidcCredentials: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("~/lib/auth/access-scopes.server", () => ({
  requireAccessAuth: mocks.requireAccessAuth,
}));
vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("~/lib/generation/workspace.server", () => ({
  loadGenerationWorkflow: mocks.loadGenerationWorkflow,
}));
vi.mock("~/lib/generation/lifecycle.server", () => ({
  requestGenerationCancellation: mocks.requestGenerationCancellation,
}));
vi.mock("~/lib/generation/launch-dispatch.server", () => ({
  dispatchImmediateGenerationLaunch: mocks.dispatchImmediateGenerationLaunch,
}));
vi.mock("~/lib/storage/blob.server", () => ({
  createBlobGateway: mocks.createBlobGateway,
}));
vi.mock("~/lib/storage/storage-env.server", () => ({
  getBlobOidcCredentials: mocks.getBlobOidcCredentials,
}));
vi.mock("~/features/text-deliverables/retry.server", () => ({
  retryTextDeliverableGeneration: mocks.retryTextDeliverableGeneration,
  loadTextDeliverableRetrySnapshot: mocks.loadTextDeliverableRetrySnapshot,
}));

const {
  default: AdvertorialWorkflowPage,
  action,
  headers,
  loader,
  meta,
} = await import("./advertorial-workflow");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const attemptId = generationAttemptIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const outputId = generationOutputIdSchema.parse(
  "88888888-8888-4888-8888-888888888888",
);

const runningData: LoaderData = {
  workflow: {
    id: workflowId,
    createdByUserId: "22222222-2222-4222-8222-222222222222",
    deliverableKind: "advertorial",
    productId: productIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    audienceId: audienceIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
    briefContext: {
      deliverableKind: "advertorial",
      angle: "The barrier story",
      offer: "20% off the starter kit",
      supportingClaims: ["Supports the skin barrier"],
      restrictions: ["No medical outcomes"],
    },
    creatorBriefDeadlineAt: null,
    parentOutputId: null,
    iterationFeedback: null,
    launchOutboxEventId: outboxEventIdSchema.parse(
      "66666666-6666-4666-8666-666666666666",
    ),
    status: "running",
    executionBindingKind: "owned",
    sdkRunId: "wrun_1",
    cancelRequestedAt: null,
    cancelRequestedByUserId: null,
    failureCode: null,
    terminalAt: null,
    createdAt: new Date("2026-08-31T12:00:00.000Z"),
    updatedAt: new Date("2026-08-31T12:00:00.000Z"),
  },
  attempts: [
    {
      id: attemptId,
      generationWorkflowId: workflowId,
      attemptNumber: 1,
      parentAttemptId: null,
      status: "rejected",
      candidateDirection: {
        summary: "A story that repeats last week's concept",
        keyElements: ["barrier"],
      },
      evaluation: {
        qualityScore: 0.82,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: false,
        claimsFindings: ["Implies a prohibited medical outcome."],
      },
      errorCode: null,
      createdAt: new Date("2026-08-31T12:01:00.000Z"),
      updatedAt: new Date("2026-08-31T12:02:00.000Z"),
    },
  ],
  outputs: [],
  providerOperations: [
    {
      operationId:
        "workflow-step:v1:outbox:66666666-6666-4666-8666-666666666666:attempt-1-direction",
      kind: "text_generation",
      status: "succeeded",
      modelRouteVersionId: "99999999-9999-4999-8999-999999999999",
      providerResponseId: "resp_direction",
      usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
      lastErrorCode: null,
    },
  ],
  sources: [
    {
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "semantic_search",
      assetId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    },
  ],
  files: [],
  retry: {
    eligible: false,
    reason: "not_terminal",
    message: "Only a failed or cancelled run can be retried.",
  },
};

const completedData: LoaderData = {
  ...runningData,
  workflow: {
    ...runningData.workflow,
    status: "completed",
    terminalAt: new Date("2026-08-31T12:30:00.000Z"),
  },
  attempts: [
    runningData.attempts[0]!,
    {
      ...runningData.attempts[0]!,
      id: generationAttemptIdSchema.parse(
        "77777777-7777-4777-8777-777777777778",
      ),
      attemptNumber: 2,
      parentAttemptId: attemptId,
      status: "accepted",
      candidateDirection: {
        summary: "A distinct barrier-first story",
        keyElements: ["barrier", "ritual"],
      },
      evaluation: {
        qualityScore: 0.9,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      errorCode: null,
    },
  ],
  outputs: [
    {
      id: outputId,
      generationWorkflowId: workflowId,
      generationAttemptId: generationAttemptIdSchema.parse(
        "77777777-7777-4777-8777-777777777778",
      ),
      versionNumber: 2,
      parentOutputId: null,
      deliverableKind: "advertorial",
      content: {
        deliverableKind: "advertorial",
        headline: "A calmer barrier routine",
        sections: [
          { heading: "The problem", body: "Complete governed narrative copy." },
        ],
        callToAction: "Learn more",
      },
      promptVersionId: promptVersionIdSchema.parse(
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      ),
      modelRouteVersionId: modelRouteVersionIdSchema.parse(
        "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      ),
      providerResponseId: "resp_generation_output",
      usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
      retentionClass: "temporary",
      promotedAt: null,
      promotedByUserId: null,
      expiresAt: new Date("2026-09-30T12:00:00.000Z"),
      deletedAt: null,
      createdAt: new Date("2026-08-31T12:20:00.000Z"),
      updatedAt: new Date("2026-08-31T12:20:00.000Z"),
    },
  ],
  retry: {
    eligible: false,
    reason: "not_terminal",
    message: "Only a failed or cancelled run can be retried.",
  },
};

const failedData: LoaderData = {
  ...runningData,
  workflow: {
    ...runningData.workflow,
    status: "failed",
    failureCode: "no_acceptable_candidate",
    terminalAt: new Date("2026-08-31T12:30:00.000Z"),
  },
  attempts: [
    {
      ...runningData.attempts[0]!,
      status: "failed",
      evaluation: null,
      errorCode: "provider_unavailable",
    },
  ],
  providerOperations: [
    {
      operationId:
        "workflow-step:v1:outbox:66666666-6666-4666-8666-666666666666:attempt-1-generate",
      kind: "text_generation",
      status: "failed",
      modelRouteVersionId: "99999999-9999-4999-8999-999999999999",
      providerResponseId: null,
      usage: null,
      lastErrorCode: "provider_unavailable",
    },
  ],
  sources: [],
  retry: { eligible: true },
};

function renderPage(
  data: LoaderData,
  stubAction: () => unknown = () => null,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/advertorial/:workflowId",
      Component: AdvertorialWorkflowPage,
      loader: () => data,
      action: stubAction,
    },
  ]);
  return render(<Stub initialEntries={[`/advertorial/${workflowId}`]} />);
}

describe("advertorial run page", () => {
  it("shows durable progress, avoidance evidence, and cancellation while active", async () => {
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    renderPage(runningData);

    expect(
      await screen.findByRole("heading", { name: "Advertorial run" }),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("running");
    expect(
      screen.getByRole("button", { name: "Cancel generation" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry with the same brief" }),
    ).toBeNull();
    // Attempt lineage with the claims finding preserved as avoidance context.
    expect(screen.getByText("Attempt 1 · version 1")).not.toBeNull();
    expect(
      screen.getByText("Implies a prohibited medical outcome."),
    ).not.toBeNull();
    // The committed brief stays visible.
    expect(screen.getByText("The barrier story")).not.toBeNull();
    expect(screen.getByText("20% off the starter kit")).not.toBeNull();
    expect(setIntervalSpy).toHaveBeenCalled();
  });

  it("renders the accepted narrative with version and temporary retention", async () => {
    renderPage(completedData);

    expect(
      await screen.findByRole("heading", { name: "A calmer barrier routine" }),
    ).not.toBeNull();
    expect(
      screen.getByText("Complete governed narrative copy."),
    ).not.toBeNull();
    expect(
      screen.getByText(/Version 2 · temporary retention · expires/u),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel generation" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry with the same brief" }),
    ).toBeNull();
  });

  it("offers retry with the authored failure classification on a failed run", async () => {
    renderPage(failedData);

    expect(
      await screen.findByText(
        "Failure classification: no_acceptable_candidate",
      ),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry with the same brief" }),
    ).not.toBeNull();
    // The failed attempt keeps its authored classification, and the
    // provenance ledger names the failed operation without a response.
    expect(
      screen.getByText("Failure classification: provider_unavailable"),
    ).not.toBeNull();
    expect(screen.getByText(/text_generation · failed/u).textContent).toContain(
      "provider_unavailable",
    );
    expect(screen.getByText("No sources were attached.")).not.toBeNull();
    expect(screen.getByText("No output has been published.")).not.toBeNull();
  });

  it("surfaces an authored retry refusal beside the run state", async () => {
    renderPage(failedData, () => ({
      success: false,
      intent: "retry",
      error: "Only a failed or cancelled run can be retried.",
    }));
    await screen.findByRole("heading", { name: "Advertorial run" });

    fireEvent.click(
      screen.getByRole("button", { name: "Retry with the same brief" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only a failed or cancelled run can be retried.",
    );
  });

  it("renders a narrative section without a heading or closing call to action", async () => {
    renderPage({
      ...completedData,
      outputs: [
        {
          ...completedData.outputs[0]!,
          content: {
            deliverableKind: "advertorial",
            headline: "A calmer barrier routine",
            sections: [{ body: "Body without a heading." }],
          },
        },
      ],
    });

    expect(await screen.findByText("Body without a heading.")).not.toBeNull();
    expect(screen.queryByText("The problem")).toBeNull();
  });

  it("says when no attempt has started yet", async () => {
    renderPage({ ...runningData, attempts: [] });
    expect(
      await screen.findByText("No attempt has started yet."),
    ).not.toBeNull();
  });

  it("explains an ineligible retry instead of hiding the answer", async () => {
    renderPage({
      ...failedData,
      retry: {
        eligible: false,
        reason: "temporary_upload_consumed",
        message:
          "This run used a temporary upload, which is bound to one run. Start a new request with a fresh upload.",
      },
    });

    expect(
      await screen.findByText(/temporary upload, which is bound to one run/u),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry with the same brief" }),
    ).toBeNull();
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Advertorial run · Beauty Co. Creative Workspace" },
    ]);
    expect(
      headers({
        loaderHeaders: new Headers(),
        parentHeaders: new Headers(),
        actionHeaders: new Headers(),
        errorHeaders: undefined,
      })["Cache-Control"],
    ).toBe("private, no-store");
  });
});

const actionAuth: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};

function actionArgs(
  form: FormData,
  idParam: string = workflowId,
): Parameters<typeof action>[0] {
  const url = new URL(`https://example.test/advertorial/${idParam}`);
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: { workflowId: idParam },
    url,
    pattern: "/advertorial/:workflowId",
    context: new RouterContextProvider(),
  };
}

function intentForm(intent: string): FormData {
  const form = new FormData();
  form.set("intent", intent);
  return form;
}

describe("advertorial run actions", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.requestGenerationCancellation
      .mockReset()
      .mockResolvedValue(undefined);
    mocks.loadTextDeliverableRetrySnapshot.mockReset().mockResolvedValue({
      workflow: { id: workflowId },
      sources: [],
    });
    mocks.retryTextDeliverableGeneration.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
  });

  it("cancels through the shared lifecycle boundary after an owner-scoped read", async () => {
    const result = await action(actionArgs(intentForm("cancel")));
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(`/advertorial/${workflowId}`);
    }
    expect(mocks.loadTextDeliverableRetrySnapshot).toHaveBeenCalledWith(
      {},
      actionAuth,
      "advertorial",
      workflowId,
    );
    expect(mocks.requestGenerationCancellation).toHaveBeenCalledTimes(1);
  });

  it("refuses cancel and retry for a session without creator scope", async () => {
    mocks.requireAccessAuth.mockReturnValue({
      ...actionAuth,
      scopes: ["reviewer"],
    });

    await expect(
      action(actionArgs(intentForm("cancel"))),
    ).rejects.toMatchObject({ status: 403 });
    await expect(action(actionArgs(intentForm("retry")))).rejects.toMatchObject(
      { status: 403 },
    );
    expect(mocks.loadTextDeliverableRetrySnapshot).not.toHaveBeenCalled();
    expect(mocks.requestGenerationCancellation).not.toHaveBeenCalled();
    expect(mocks.retryTextDeliverableGeneration).not.toHaveBeenCalled();
  });

  it("retries into a fresh committed run and redirects to it", async () => {
    mocks.retryTextDeliverableGeneration.mockResolvedValue({
      workflowId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });

    const result = await action(actionArgs(intentForm("retry")));
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(
        "/advertorial/dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      );
    }
    expect(mocks.retryTextDeliverableGeneration).toHaveBeenCalledWith(
      {},
      actionAuth,
      "advertorial",
      workflowId,
      expect.any(Date),
    );
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
  });

  it("returns an authored 409 when the retry is refused", async () => {
    mocks.retryTextDeliverableGeneration.mockRejectedValue(
      new Response("Only a failed or cancelled run can be retried.", {
        status: 409,
      }),
    );

    const result = await action(actionArgs(intentForm("retry")));
    expect(result instanceof Response).toBe(false);
    if (!(result instanceof Response)) {
      expect(result.init?.status).toBe(409);
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.error).toBe(
          "Only a failed or cancelled run can be retried.",
        );
      }
    }
    expect(mocks.dispatchImmediateGenerationLaunch).not.toHaveBeenCalled();
  });

  it("refuses an unknown intent and a malformed workflow id", async () => {
    const unknown = await action(actionArgs(intentForm("promote")));
    expect(unknown instanceof Response).toBe(false);
    if (!(unknown instanceof Response)) {
      expect(unknown.init?.status).toBe(400);
    }
    await expect(
      action(actionArgs(intentForm("cancel"), "not-a-uuid")),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("advertorial run loader", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.createBlobGateway.mockReset().mockReturnValue({});
    mocks.getBlobOidcCredentials.mockReset().mockReturnValue({});
  });

  it("returns the read model with a retry decision for this deliverable", async () => {
    const { retry: _unused, ...readModel } = failedData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue(readModel);

    const url = new URL(`https://example.test/advertorial/${workflowId}`);
    const data = await loader({
      request: new Request(url),
      params: { workflowId },
      url,
      pattern: "/advertorial/:workflowId",
      context: new RouterContextProvider(),
    });
    expect(data.workflow.id).toBe(workflowId);
    expect(data.retry.eligible).toBe(true);
  });

  it("hides another deliverable's run behind the same 404 as absence", async () => {
    const { retry: _unused, ...readModel } = runningData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue({
      ...readModel,
      workflow: { ...readModel.workflow, deliverableKind: "tof_ad" },
    });

    const url = new URL(`https://example.test/advertorial/${workflowId}`);
    await expect(
      loader({
        request: new Request(url),
        params: { workflowId },
        url,
        pattern: "/advertorial/:workflowId",
        context: new RouterContextProvider(),
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
