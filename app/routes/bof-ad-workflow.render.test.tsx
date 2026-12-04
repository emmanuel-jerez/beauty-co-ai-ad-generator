// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  default: BofAdWorkflowPage,
  action,
  headers,
  loader,
  meta,
} = await import("./bof-ad-workflow");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => cleanup());

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const attemptId = generationAttemptIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);
const outputId = generationOutputIdSchema.parse(
  "88888888-8888-4888-8888-888888888888",
);

const completedData: LoaderData = {
  workflow: {
    id: workflowId,
    createdByUserId: "22222222-2222-4222-8222-222222222222",
    deliverableKind: "bof_ad",
    productId: productIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    audienceId: audienceIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
    briefContext: {
      deliverableKind: "bof_ad",
      outputMode: "image_only",
      quantity: 1,
      placements: [{ name: "Square", pixelWidth: 1080, pixelHeight: 1080 }],
      offer: "Bundle and save 25%",
      callToAction: "Buy the bundle",
      requiredBadges: ["30-day guarantee"],
      requiredClaims: [],
      prohibitedClaims: [],
    },
    creatorBriefDeadlineAt: null,
    parentOutputId: null,
    iterationFeedback: null,
    launchOutboxEventId: outboxEventIdSchema.parse(
      "66666666-6666-4666-8666-666666666666",
    ),
    status: "completed",
    executionBindingKind: "owned",
    sdkRunId: "wrun_1",
    cancelRequestedAt: null,
    cancelRequestedByUserId: null,
    failureCode: null,
    terminalAt: new Date("2026-09-01T12:30:00.000Z"),
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
    updatedAt: new Date("2026-09-01T12:30:00.000Z"),
  },
  attempts: [
    {
      id: attemptId,
      generationWorkflowId: workflowId,
      attemptNumber: 1,
      parentAttemptId: null,
      status: "accepted",
      candidateDirection: {
        summary: "A product-forward bundle hero",
        keyElements: ["bundle", "guarantee"],
      },
      evaluation: {
        qualityScore: 0.91,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      errorCode: null,
      createdAt: new Date("2026-09-01T12:01:00.000Z"),
      updatedAt: new Date("2026-09-01T12:02:00.000Z"),
    },
  ],
  outputs: [
    {
      id: outputId,
      generationWorkflowId: workflowId,
      generationAttemptId: attemptId,
      versionNumber: 1,
      parentOutputId: null,
      deliverableKind: "bof_ad",
      content: {
        deliverableKind: "bof_ad",
        items: [
          {
            placementName: "Square",
            imageDirection:
              "The bundle centered on white with the guarantee badge bottom-right.",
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
      usage: {
        inputTokens: 10,
        outputTokens: 14,
        totalTokens: 24,
        imageCount: 1,
      },
      retentionClass: "temporary",
      promotedAt: null,
      promotedByUserId: null,
      expiresAt: new Date("2026-10-01T12:00:00.000Z"),
      deletedAt: null,
      createdAt: new Date("2026-09-01T12:20:00.000Z"),
      updatedAt: new Date("2026-09-01T12:20:00.000Z"),
    },
  ],
  providerOperations: [],
  sources: [],
  files: [
    {
      id: "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1",
      generationOutputId: outputId,
      itemIndex: 0,
      contentType: "image/png",
      pixelWidth: 1080,
      pixelHeight: 1080,
      read: {
        url: "https://blob.example.test/generated/square.png?token=1",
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

describe("bottom-of-funnel ad run page", () => {
  it("renders an image-only version as private images without copy", async () => {
    const Stub = createRoutesStub([
      {
        path: "/bof-ad/:workflowId",
        Component: BofAdWorkflowPage,
        loader: () => completedData,
        action: () => null,
      },
    ]);
    render(<Stub initialEntries={[`/bof-ad/${workflowId}`]} />);

    expect(
      await screen.findByRole("heading", { name: "Bottom-of-funnel ad run" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Back to bottom-of-funnel ad requests" })
        .getAttribute("href"),
    ).toBe("/bof-ad");
    expect(screen.getByText("Images only")).not.toBeNull();
    expect(screen.getByText("Bundle and save 25%")).not.toBeNull();
    const gallery = screen.getByRole("list", { name: "Generated ad items" });
    const image = gallery.querySelector("img");
    expect(image?.getAttribute("src")).toBe(
      "https://blob.example.test/generated/square.png?token=1",
    );
    expect(image?.getAttribute("width")).toBe("1080");
    expect(
      screen.getByText(/1080×1080 · image\/png · private link valid until/u),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "Image direction: The bundle centered on white with the guarantee badge bottom-right.",
      ),
    ).not.toBeNull();
    expect(gallery.querySelector("h4")).toBeNull();
    expect(screen.getAllByText("Square · 1080×1080 px")).toHaveLength(2);
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Bottom-of-funnel ad run · Beauty Co. Creative Workspace" },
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

describe("bottom-of-funnel ad run loader and action kind scoping", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.createBlobGateway.mockReset().mockReturnValue({});
    mocks.getBlobOidcCredentials.mockReset().mockReturnValue({});
    mocks.retryAdGeneration.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
  });

  function loaderArgs(): Parameters<typeof loader>[0] {
    const url = new URL(`https://example.test/bof-ad/${workflowId}`);
    return {
      request: new Request(url),
      params: { workflowId },
      url,
      pattern: "/bof-ad/:workflowId",
      context: new RouterContextProvider(),
    };
  }

  it("hides a top-of-funnel run behind the same 404 as absence", async () => {
    const { retry: _unused, ...readModel } = completedData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue({
      ...readModel,
      workflow: { ...readModel.workflow, deliverableKind: "tof_ad" },
    });
    await expect(loader(loaderArgs())).rejects.toMatchObject({ status: 404 });
  });

  it("returns the read model with the bottom-of-funnel retry decision", async () => {
    const { retry: _unused, ...readModel } = completedData;
    mocks.loadGenerationWorkflow.mockReset().mockResolvedValue({
      ...readModel,
      workflow: {
        ...readModel.workflow,
        status: "cancelled",
        terminalAt: new Date("2026-09-01T12:30:00.000Z"),
      },
    });
    const data = await loader(loaderArgs());
    expect(data.retry).toEqual({ eligible: true });
  });

  it("retries through the bottom-of-funnel kind scope", async () => {
    mocks.retryAdGeneration.mockResolvedValue({
      workflowId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    const form = new FormData();
    form.set("intent", "retry");
    const url = new URL(`https://example.test/bof-ad/${workflowId}`);
    const result = await action({
      request: new Request(url, { method: "POST", body: form }),
      params: { workflowId },
      url,
      pattern: "/bof-ad/:workflowId",
      context: new RouterContextProvider(),
    });
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.headers.get("Location")).toBe(
        "/bof-ad/dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      );
    }
    expect(mocks.retryAdGeneration).toHaveBeenCalledWith(
      {},
      actionAuth,
      "bof_ad",
      workflowId,
      expect.any(Date),
    );
  });
});
