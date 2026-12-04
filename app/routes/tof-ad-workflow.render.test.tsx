// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdBriefContext } from "~/features/ad-deliverables/ad-deliverables.types";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import {
  generationAttemptIdSchema,
  generationOutputIdSchema,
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
  retryAdGeneration: vi.fn(),
  loadAdRetrySnapshot: vi.fn(),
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
vi.mock("~/features/ad-deliverables/ad-retry.server", () => ({
  retryAdGeneration: mocks.retryAdGeneration,
  loadAdRetrySnapshot: mocks.loadAdRetrySnapshot,
}));

const {
  default: TofAdWorkflowPage,
  action,
  headers,
  loader,
  meta,
} = await import("./tof-ad-workflow");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const rejectedAttemptId = generationAttemptIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const acceptedAttemptId = generationAttemptIdSchema.parse(
  "77777777-7777-4777-8777-777777777778",
);
const rejectedOutputId = generationOutputIdSchema.parse(
  "88888888-8888-4888-8888-888888888887",
);
const acceptedOutputId = generationOutputIdSchema.parse(
  "88888888-8888-4888-8888-888888888888",
);

const tofBrief: AdBriefContext = {
  deliverableKind: "tof_ad",
  outputMode: "image_and_copy",
  quantity: 2,
  placements: [
    {
      name: "Meta feed",
      pixelWidth: 1080,
      pixelHeight: 1350,
      aspectRatio: "4:5",
    },
    { name: "Story", aspectRatio: "9:16" },
  ],
  styleDirection: "Clean studio light",
  offer: "20% off the starter kit",
  callToAction: "Shop now",
  requiredBadges: ["Dermatologist reviewed"],
  requiredClaims: ["Supports the skin barrier"],
  prohibitedClaims: ["Cures eczema"],
  textOverlayRequirements: "Badge top-left",
};

const runningData: LoaderData = {
  workflow: {
    id: workflowId,
    createdByUserId: "22222222-2222-4222-8222-222222222222",
    deliverableKind: "tof_ad",
    productId: productIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    audienceId: audienceIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
    briefContext: tofBrief,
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
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
    updatedAt: new Date("2026-09-01T12:00:00.000Z"),
  },
  attempts: [
    {
      id: rejectedAttemptId,
      generationWorkflowId: workflowId,
      attemptNumber: 1,
      parentAttemptId: null,
      status: "rejected",
      candidateDirection: {
        summary: "A misspelled overlay concept",
        keyElements: ["product"],
      },
      evaluation: {
        qualityScore: 0.8,
        qualityFloorPassed: true,
        brandSafetyPassed: false,
        brandSafetyFindings: [
          "The rendered overlay misspells the product name.",
        ],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      errorCode: null,
      createdAt: new Date("2026-09-01T12:01:00.000Z"),
      updatedAt: new Date("2026-09-01T12:02:00.000Z"),
    },
  ],
  outputs: [],
  providerOperations: [
    {
      operationId:
        "workflow-step:v1:outbox:66666666-6666-4666-8666-666666666666:attempt-1-image-0",
      kind: "image_generation",
      status: "succeeded",
      modelRouteVersionId: "99999999-9999-4999-8999-999999999999",
      providerResponseId: "resp_image_0",
      usage: {
        inputTokens: 5,
        outputTokens: 7,
        totalTokens: 12,
        imageCount: 1,
      },
      lastErrorCode: null,
    },
  ],
  sources: [
    {
      kind: "library_reference",
      purpose: "product_visual",
      selectionMethod: "exact",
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

const acceptedOutput: LoaderData["outputs"][number] = {
  id: acceptedOutputId,
  generationWorkflowId: workflowId,
  generationAttemptId: acceptedAttemptId,
  versionNumber: 2,
  parentOutputId: null,
  deliverableKind: "tof_ad",
  content: {
    deliverableKind: "tof_ad",
    items: [
      {
        placementName: "Meta feed",
        copy: {
          headline: "The five-second mirror check",
          primaryText: "Governed first-item copy about the morning routine.",
          description: "A short description.",
          callToAction: "Shop now",
          overlayText: "Dermatologist reviewed",
        },
        imageDirection: "Product on a marble shelf in soft morning light.",
      },
      {
        placementName: "Story",
        copy: {
          headline: "What your skin does overnight",
          primaryText: "Governed second-item copy.",
          callToAction: "Shop now",
        },
        imageDirection: "Vertical bathroom scene with the product centered.",
      },
    ],
  },
  promptVersionId: promptVersionIdSchema.parse(
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  ),
  modelRouteVersionId: modelRouteVersionIdSchema.parse(
    "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  ),
  providerResponseId: "resp_generation_output",
  usage: { inputTokens: 15, outputTokens: 21, totalTokens: 36, imageCount: 2 },
  retentionClass: "temporary",
  promotedAt: null,
  promotedByUserId: null,
  expiresAt: new Date("2026-10-01T12:00:00.000Z"),
  deletedAt: null,
  createdAt: new Date("2026-09-01T12:20:00.000Z"),
  updatedAt: new Date("2026-09-01T12:20:00.000Z"),
};

const completedData: LoaderData = {
  ...runningData,
  workflow: {
    ...runningData.workflow,
    status: "completed",
    terminalAt: new Date("2026-09-01T12:30:00.000Z"),
  },
  attempts: [
    runningData.attempts[0]!,
    {
      ...runningData.attempts[0]!,
      id: acceptedAttemptId,
      attemptNumber: 2,
      parentAttemptId: rejectedAttemptId,
      status: "accepted",
      candidateDirection: {
        summary: "A calm mirror-moment hook",
        keyElements: ["product", "morning"],
      },
      evaluation: {
        qualityScore: 0.9,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
    },
  ],
  outputs: [acceptedOutput],
  files: [
    {
      id: "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1",
      generationOutputId: acceptedOutputId,
      itemIndex: 0,
      contentType: "image/png",
      pixelWidth: 1080,
      pixelHeight: 1350,
      read: {
        url: "https://blob.example.test/generated/feed.png?token=1",
        validUntil: Date.UTC(2026, 8, 1, 12, 35),
      },
    },
    {
      id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2",
      generationOutputId: acceptedOutputId,
      itemIndex: 1,
      contentType: "image/png",
      pixelWidth: 1080,
      pixelHeight: 1920,
      read: {
        url: "https://blob.example.test/generated/story.png?token=2",
        validUntil: Date.UTC(2026, 8, 1, 12, 35),
      },
    },
    // A rejected attempt's image is never published beside the accepted
    // version; the read model would not mint it, and the gallery must not
    // show it even if it did.
    {
      id: "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3",
      generationOutputId: rejectedOutputId,
      itemIndex: 0,
      contentType: "image/png",
      pixelWidth: 1080,
      pixelHeight: 1350,
      read: {
        url: "https://blob.example.test/generated/rejected.png?token=3",
        validUntil: Date.UTC(2026, 8, 1, 12, 35),
      },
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
    failureCode: "provider_request_rejected",
    terminalAt: new Date("2026-09-01T12:30:00.000Z"),
  },
  attempts: [
    {
      ...runningData.attempts[0]!,
      status: "failed",
      evaluation: null,
      errorCode: "provider_request_rejected",
    },
  ],
  providerOperations: [
    runningData.providerOperations[0]!,
    {
      operationId:
        "workflow-step:v1:outbox:66666666-6666-4666-8666-666666666666:attempt-1-image-1",
      kind: "image_generation",
      status: "failed",
      modelRouteVersionId: "99999999-9999-4999-8999-999999999999",
      providerResponseId: null,
      usage: null,
      lastErrorCode: "provider_request_rejected",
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
      path: "/tof-ad/:workflowId",
      Component: TofAdWorkflowPage,
      loader: () => data,
      action: stubAction,
    },
  ]);
  return render(<Stub initialEntries={[`/tof-ad/${workflowId}`]} />);
}

describe("top-of-funnel ad run page", () => {
  it("shows durable progress, avoidance evidence, the brief, and cancellation while active", async () => {
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    renderPage(runningData);

    expect(
      await screen.findByRole("heading", { name: "Top-of-funnel ad run" }),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("running");
    expect(
      screen.getByRole("button", { name: "Cancel generation" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry with the same brief" }),
    ).toBeNull();
    // Attempt lineage with the visual brand finding preserved as avoidance
    // context.
    expect(screen.getByText("Attempt 1 · version 1")).not.toBeNull();
    expect(
      screen.getByText("The rendered overlay misspells the product name."),
    ).not.toBeNull();
    // The committed placement-aware brief stays visible.
    expect(screen.getByText("Images and copy")).not.toBeNull();
    expect(screen.getByText("Meta feed · 1080×1350 px · 4:5")).not.toBeNull();
    expect(screen.getByText("Story · 9:16")).not.toBeNull();
    expect(screen.getByText("Dermatologist reviewed")).not.toBeNull();
    expect(screen.getByText("Badge top-left")).not.toBeNull();
    expect(screen.getByText(/private and unpublished/u)).not.toBeNull();
    expect(setIntervalSpy).toHaveBeenCalled();
  });

  it("renders the accepted version as a gallery of real copy and private images", async () => {
    renderPage(completedData);

    expect(
      await screen.findByText(/Version 2 · temporary retention · expires/u),
    ).not.toBeNull();
    const gallery = screen.getByRole("list", { name: "Generated ad items" });
    const images = gallery.querySelectorAll("img");
    expect(images).toHaveLength(2);
    expect(images[0]?.getAttribute("src")).toBe(
      "https://blob.example.test/generated/feed.png?token=1",
    );
    expect(images[0]?.getAttribute("alt")).toBe("Generated image for item 1");
    expect(images[0]?.getAttribute("width")).toBe("1080");
    expect(images[0]?.getAttribute("height")).toBe("1350");
    expect(images[1]?.getAttribute("src")).toBe(
      "https://blob.example.test/generated/story.png?token=2",
    );
    // The rejected attempt's image is not shown.
    expect(gallery.querySelector('img[src*="rejected.png"]')).toBeNull();
    expect(
      screen.getByText(/1080×1350 · image\/png · private link valid until/u),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "The five-second mirror check" }),
    ).not.toBeNull();
    expect(
      screen.getByText("Governed first-item copy about the morning routine."),
    ).not.toBeNull();
    expect(screen.getByText("A short description.")).not.toBeNull();
    expect(
      screen.getByText("Overlay text: Dermatologist reviewed"),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "Image direction: Product on a marble shelf in soft morning light.",
      ),
    ).not.toBeNull();
    expect(screen.getAllByText("Meta feed · 1080×1350 px · 4:5")).toHaveLength(
      2,
    );
    expect(
      screen.queryByRole("button", { name: "Cancel generation" }),
    ).toBeNull();
  });

  it("renders a copy-only version without images or missing-image notices", async () => {
    renderPage({
      ...completedData,
      workflow: {
        ...completedData.workflow,
        briefContext: { ...tofBrief, outputMode: "copy_only" },
      },
      outputs: [
        {
          ...acceptedOutput,
          content: {
            deliverableKind: "tof_ad",
            items: [
              {
                placementName: "Meta feed",
                copy: {
                  headline: "Copy-only headline",
                  primaryText: "Copy-only body.",
                  callToAction: "Shop now",
                },
              },
            ],
          },
        },
      ],
      files: [],
    });

    expect(
      await screen.findByRole("heading", { name: "Copy-only headline" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("list", { name: "Generated ad items" })
        .querySelector("img"),
    ).toBeNull();
    expect(
      screen.queryByText(/No private image is currently readable/u),
    ).toBeNull();
  });

  it("says when an image the mode promised is not readable", async () => {
    renderPage({ ...completedData, files: [] });
    expect(
      await screen.findAllByText(
        "No private image is currently readable for this item.",
      ),
    ).toHaveLength(2);
  });

  it("offers retry with the authored failure classification on a failed run", async () => {
    renderPage(failedData);

    // The run's failure classification and the failed attempt's own carry
    // the same authored code, and both stay visible.
    expect(
      await screen.findAllByText(
        "Failure classification: provider_request_rejected",
      ),
    ).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Retry with the same brief" }),
    ).not.toBeNull();
    // Both image operations stay in the ledger: the succeeded first image and
    // the failed second one, with its authored classification.
    expect(screen.getByText(/image_generation · succeeded/u)).not.toBeNull();
    expect(
      screen.getByText(/image_generation · failed/u).textContent,
    ).toContain("provider_request_rejected");
    expect(screen.getByText("No sources were attached.")).not.toBeNull();
    expect(screen.getByText("No output has been published.")).not.toBeNull();
  });

  it("surfaces an authored retry refusal beside the run state", async () => {
    renderPage(failedData, () => ({
      success: false,
      intent: "retry",
      error: "Only a failed or cancelled run can be retried.",
    }));
    await screen.findByRole("heading", { name: "Top-of-funnel ad run" });

    fireEvent.click(
      screen.getByRole("button", { name: "Retry with the same brief" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only a failed or cancelled run can be retried.",
    );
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
      { title: "Top-of-funnel ad run · Beauty Co. Creative Workspace" },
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
  const url = new URL(`https://example.test/tof-ad/${idParam}`);
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: { workflowId: idParam },
    url,
    pattern: "/tof-ad/:workflowId",
    context: new RouterContextProvider(),
  };
}

function intentForm(intent: string): FormData {
  const form = new FormData();
  form.set("intent", intent);
  return form;
}

describe("top-of-funnel ad run actions", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.requestGenerationCancellation
      .mockReset()
      .mockResolvedValue(undefined);
    mocks.loadAdRetrySnapshot.mockReset().mockResolvedValue({
      workflow: { id: workflowId },
      sources: [],
    });
    mocks.retryAdGeneration.mockReset();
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
      expect(result.headers.get("Location")).toBe(`/tof-ad/${workflowId}`);
    }
    expect(mocks.loadAdRetrySnapshot).toHaveBeenCalledWith(
      {},
      actionAuth,
      "tof_ad",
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
    expect(mocks.loadAdRetrySnapshot).not.toHaveBeenCalled();
    expect(mocks.requestGenerationCancellation).not.toHaveBeenCalled();
    expect(mocks.retryAdGeneration).not.toHaveBeenCalled();
  });

  it("retries into a fresh committed run and redirects to it", async () => {
    mocks.retryAdGeneration.mockResolvedValue({
      workflowId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });

    const result = await action(actionArgs(intentForm("retry")));
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe(
        "/tof-ad/dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      );
    }
    expect(mocks.retryAdGeneration).toHaveBeenCalledWith(
      {},
      actionAuth,
      "tof_ad",
      workflowId,
      expect.any(Date),
    );
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
  });

  it("returns an authored 409 when the retry is refused", async () => {
    mocks.retryAdGeneration.mockRejectedValue(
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
    const unknown = await action(actionArgs(intentForm("export")));
    expect(unknown instanceof Response).toBe(false);
    if (!(unknown instanceof Response)) {
      expect(unknown.init?.status).toBe(400);
    }
    await expect(
      action(actionArgs(intentForm("cancel"), "not-a-uuid")),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("top-of-funnel ad run loader", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.createBlobGateway.mockReset().mockReturnValue({});
    mocks.getBlobOidcCredentials.mockReset().mockReturnValue({});
  });

  function loaderArgs(
    idParam: string = workflowId,
  ): Parameters<typeof loader>[0] {
    const url = new URL(`https://example.test/tof-ad/${idParam}`);
    return {
      request: new Request(url),
      params: { workflowId: idParam },
      url,
      pattern: "/tof-ad/:workflowId",
      context: new RouterContextProvider(),
    };
  }

  it("returns the read model with a retry decision for this deliverable", async () => {
    const { retry: _unused, ...readModel } = failedData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue(readModel);

    const data = await loader(loaderArgs());
    expect(data.workflow.id).toBe(workflowId);
    expect(data.retry.eligible).toBe(true);
  });

  it("hides another deliverable's run behind the same 404 as absence", async () => {
    const { retry: _unused, ...readModel } = runningData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue({
      ...readModel,
      workflow: { ...readModel.workflow, deliverableKind: "bof_ad" },
    });

    await expect(loader(loaderArgs())).rejects.toMatchObject({ status: 404 });
    await expect(loader(loaderArgs("not-a-uuid"))).rejects.toMatchObject({
      status: 404,
    });
  });
});
