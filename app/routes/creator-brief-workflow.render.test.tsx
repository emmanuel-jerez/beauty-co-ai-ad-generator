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
  default: CreatorBriefWorkflowPage,
  action,
  headers,
  loader,
  meta,
} = await import("./creator-brief-workflow");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => cleanup());

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const acceptedAttemptId = generationAttemptIdSchema.parse(
  "77777777-7777-4777-8777-777777777777",
);

const completedData: LoaderData = {
  workflow: {
    id: workflowId,
    createdByUserId: "22222222-2222-4222-8222-222222222222",
    deliverableKind: "creator_brief",
    productId: productIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    audienceId: audienceIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
    briefContext: {
      deliverableKind: "creator_brief",
      angle: "Morning routine reset",
      platform: "Instagram",
      targetDurationSeconds: 45,
      deliverableFormat: "Vertical video",
      deadlineAt: "2026-09-20T09:00:00.000Z",
      talkingPoints: ["Open on the morning problem"],
      requiredShots: ["Close-up of the texture"],
      requiredClaims: ["Supports the skin barrier"],
      prohibitedClaims: ["Cures eczema"],
      callToAction: "Tap the link",
    },
    creatorBriefDeadlineAt: new Date("2026-09-20T09:00:00.000Z"),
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
    terminalAt: new Date("2026-08-31T12:30:00.000Z"),
    createdAt: new Date("2026-08-31T12:00:00.000Z"),
    updatedAt: new Date("2026-08-31T12:30:00.000Z"),
  },
  attempts: [
    {
      id: acceptedAttemptId,
      generationWorkflowId: workflowId,
      attemptNumber: 1,
      parentAttemptId: null,
      status: "accepted",
      candidateDirection: {
        summary: "A first-person morning reset story",
        keyElements: ["morning"],
      },
      evaluation: {
        qualityScore: 0.88,
        qualityFloorPassed: true,
        brandSafetyPassed: true,
        brandSafetyFindings: [],
        claimsCompliancePassed: true,
        claimsFindings: [],
      },
      errorCode: null,
      createdAt: new Date("2026-08-31T12:01:00.000Z"),
      updatedAt: new Date("2026-08-31T12:20:00.000Z"),
    },
  ],
  outputs: [
    {
      id: generationOutputIdSchema.parse(
        "88888888-8888-4888-8888-888888888888",
      ),
      generationWorkflowId: workflowId,
      generationAttemptId: acceptedAttemptId,
      versionNumber: 1,
      parentOutputId: null,
      deliverableKind: "creator_brief",
      content: {
        deliverableKind: "creator_brief",
        overview: "Shoot a morning reset video for Instagram.",
        talkingPoints: ["Open on the morning problem"],
        shotList: [
          {
            description: "Close-up of the texture",
            notes: "Natural window light",
          },
        ],
        script: "Beat one: the 6am mirror moment.",
        callToAction: "Tap the link",
        claimsToInclude: ["Supports the skin barrier"],
        claimsToAvoid: ["Cures eczema"],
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
  providerOperations: [],
  sources: [],
  files: [],
  retry: {
    eligible: false,
    reason: "not_terminal",
    message: "Only a failed or cancelled run can be retried.",
  },
};

const cancelledData: LoaderData = {
  ...completedData,
  workflow: {
    ...completedData.workflow,
    status: "cancelled",
    cancelRequestedAt: new Date("2026-08-31T12:10:00.000Z"),
    cancelRequestedByUserId: "22222222-2222-4222-8222-222222222222",
  },
  outputs: [],
  retry: { eligible: true },
};

function renderPage(data: LoaderData): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/creator-brief/:workflowId",
      Component: CreatorBriefWorkflowPage,
      loader: () => data,
      action: () => null,
    },
  ]);
  return render(<Stub initialEntries={[`/creator-brief/${workflowId}`]} />);
}

describe("creator-brief run page", () => {
  it("renders the accepted brief as a working document with its deadline", async () => {
    renderPage(completedData);

    expect(
      await screen.findByRole("heading", { name: "Creator-brief run" }),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("completed");
    expect(
      screen.getByText("Shoot a morning reset video for Instagram."),
    ).not.toBeNull();
    expect(screen.getByText("Beat one: the 6am mirror moment.")).not.toBeNull();
    // The structured deadline shows as workflow metadata and beside the output.
    expect(screen.getAllByText(/Deadline/u).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Cures eczema").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(
      screen.getByText(/Version 1 · temporary retention · expires/u),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry with the same brief" }),
    ).toBeNull();
  });

  it("offers retry on a cancelled run and keeps rejected evidence visible", async () => {
    renderPage(cancelledData);

    expect(await screen.findByRole("status")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("cancelled");
    expect(
      screen.getByRole("button", { name: "Retry with the same brief" }),
    ).not.toBeNull();
    expect(
      screen.getByText(/No attempt has cleared every gate yet/u),
    ).not.toBeNull();
  });

  it("renders a lean brief without a script, notes, deadline, or claims lists", async () => {
    renderPage({
      ...completedData,
      workflow: { ...completedData.workflow, creatorBriefDeadlineAt: null },
      outputs: [
        {
          ...completedData.outputs[0]!,
          content: {
            deliverableKind: "creator_brief",
            overview: "Shoot a lean brief.",
            talkingPoints: ["One point"],
            shotList: [{ description: "One shot" }],
            callToAction: "Tap the link",
            claimsToInclude: [],
            claimsToAvoid: [],
          },
        },
      ],
    });

    expect(await screen.findByText("Shoot a lean brief.")).not.toBeNull();
    expect(screen.getByText("One shot")).not.toBeNull();
    expect(screen.queryByText("Suggested script")).toBeNull();
    expect(screen.queryByText("Claims to include")).toBeNull();
    expect(screen.queryByText(/Deadline:/u)).toBeNull();
  });

  it("says when no attempt has started yet", async () => {
    renderPage({ ...cancelledData, attempts: [] });
    expect(
      await screen.findByText("No attempt has started yet."),
    ).not.toBeNull();
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Creator-brief run · Beauty Co. Creative Workspace" },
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

describe("creator-brief run loader and action kind scoping", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.createBlobGateway.mockReset().mockReturnValue({});
    mocks.getBlobOidcCredentials.mockReset().mockReturnValue({});
    mocks.retryTextDeliverableGeneration.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 0,
      dispatched: 0,
      retried: 0,
      exhausted: 0,
    });
  });

  it("hides an advertorial run behind the same 404 as absence", async () => {
    const { retry: _unused, ...readModel } = completedData;
    mocks.loadGenerationWorkflow.mockResolvedValue({
      ...readModel,
      workflow: { ...readModel.workflow, deliverableKind: "advertorial" },
    });

    const url = new URL(`https://example.test/creator-brief/${workflowId}`);
    await expect(
      loader({
        request: new Request(url),
        params: { workflowId },
        url,
        pattern: "/creator-brief/:workflowId",
        context: new RouterContextProvider(),
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("retries through the creator-brief kind scope", async () => {
    mocks.retryTextDeliverableGeneration.mockResolvedValue({
      workflowId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      launchOutboxEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    const form = new FormData();
    form.set("intent", "retry");
    const url = new URL(`https://example.test/creator-brief/${workflowId}`);

    const result = await action({
      request: new Request(url, { method: "POST", body: form }),
      params: { workflowId },
      url,
      pattern: "/creator-brief/:workflowId",
      context: new RouterContextProvider(),
    });
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.headers.get("Location")).toBe(
        "/creator-brief/dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      );
    }
    expect(mocks.retryTextDeliverableGeneration).toHaveBeenCalledWith(
      {},
      actionAuth,
      "creator_brief",
      workflowId,
      expect.any(Date),
    );
  });
});
