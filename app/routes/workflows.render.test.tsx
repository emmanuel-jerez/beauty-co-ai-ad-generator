// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/workflows";
import type { WorkflowCenterActionData } from "~/features/workflows/workflow-center-action.server";
import type { WorkflowCenterRow } from "~/features/workflows/workflow-center-policy";
import type { WorkflowCenterData } from "~/features/workflows/workflow-center.server";
import type { AccessAuthContext } from "~/lib/auth/auth.types";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  loadWorkflowCenter: vi.fn(),
  loadOwnedWorkflowSummary: vi.fn(),
  requestGenerationCancellation: vi.fn(),
  retryTextDeliverableGeneration: vi.fn(),
  retryAdGeneration: vi.fn(),
  dispatchImmediateGenerationLaunch: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("~/lib/auth/access-scopes.server", () => ({
  requireAccessAuth: mocks.requireAccessAuth,
}));
vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("~/features/workflows/workflow-center.server", () => ({
  loadWorkflowCenter: mocks.loadWorkflowCenter,
  loadOwnedWorkflowSummary: mocks.loadOwnedWorkflowSummary,
}));
vi.mock("~/lib/generation/lifecycle.server", () => ({
  requestGenerationCancellation: mocks.requestGenerationCancellation,
}));
vi.mock("~/lib/generation/launch-dispatch.server", () => ({
  dispatchImmediateGenerationLaunch: mocks.dispatchImmediateGenerationLaunch,
}));
vi.mock("~/features/text-deliverables/retry.server", () => ({
  retryTextDeliverableGeneration: mocks.retryTextDeliverableGeneration,
}));
vi.mock("~/features/ad-deliverables/ad-retry.server", () => ({
  retryAdGeneration: mocks.retryAdGeneration,
}));

const {
  default: WorkflowCenter,
  action,
  headers,
  loader,
  meta,
} = await import("./workflows");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const RUNNING_ADVERTORIAL = "11111111-1111-4111-8111-111111111111";
const FAILED_TOF = "22222222-2222-4222-8222-222222222222";
const RETRY_OF_TOF = "33333333-3333-4333-8333-333333333333";
const CANCELLED_BRIEF = "44444444-4444-4444-8444-444444444444";
const COMPLETED_BOF = "55555555-5555-4555-8555-555555555555";

const auth: AccessAuthContext = {
  userId: "99999999-9999-4999-8999-999999999999",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  scopes: ["creator"],
  clerkUserId: "user_123",
  clerkSessionId: "sess_123",
};

function row(overrides: Partial<WorkflowCenterRow>): WorkflowCenterRow {
  return {
    id: RUNNING_ADVERTORIAL,
    deliverableKind: "advertorial",
    status: "running",
    failureCode: null,
    createdAt: new Date("2026-09-01T12:00:00.000Z"),
    terminalAt: null,
    attemptCount: 1,
    acceptedAttemptCount: 0,
    latestAttemptStatus: "generating",
    versionCount: 0,
    sourceCount: 2,
    temporaryUntil: null,
    retriedFromWorkflowId: null,
    retriedByWorkflowIds: [],
    retrying: false,
    retry: {
      eligible: false,
      reason: "not_terminal",
      message: "Only a failed or cancelled run can be retried.",
    },
    ...overrides,
  };
}

const rows: WorkflowCenterRow[] = [
  row({}),
  row({
    id: RETRY_OF_TOF,
    deliverableKind: "tof_ad",
    status: "queued",
    attemptCount: 0,
    latestAttemptStatus: null,
    retriedFromWorkflowId: FAILED_TOF,
  }),
  row({
    id: FAILED_TOF,
    deliverableKind: "tof_ad",
    status: "failed",
    failureCode: "no_acceptable_candidate",
    terminalAt: new Date("2026-09-01T12:30:00.000Z"),
    attemptCount: 2,
    latestAttemptStatus: "rejected",
    versionCount: 2,
    retriedByWorkflowIds: [RETRY_OF_TOF],
    retrying: true,
    retry: { eligible: true },
  }),
  row({
    id: CANCELLED_BRIEF,
    deliverableKind: "creator_brief",
    status: "cancelled",
    terminalAt: new Date("2026-09-01T12:40:00.000Z"),
    sourceCount: 1,
    retry: {
      eligible: false,
      reason: "temporary_upload_consumed",
      message:
        "This run used a temporary upload, which is bound to one run. Start a new request with a fresh upload.",
    },
  }),
  row({
    id: COMPLETED_BOF,
    deliverableKind: "bof_ad",
    status: "completed",
    terminalAt: new Date("2026-09-01T12:50:00.000Z"),
    attemptCount: 2,
    acceptedAttemptCount: 1,
    latestAttemptStatus: "accepted",
    versionCount: 2,
    temporaryUntil: new Date("2026-10-01T12:50:00.000Z"),
  }),
];

const counts: WorkflowCenterData["counts"] = {
  all: 5,
  active: 2,
  queued: 1,
  running: 1,
  completed: 1,
  failed: 1,
  cancelled: 1,
  retrying: 1,
};

function pageData(
  overrides: Partial<WorkflowCenterData> = {},
): WorkflowCenterData {
  return { filter: "all", rows, counts, ...overrides };
}

function props(
  loaderData: WorkflowCenterData,
  actionData: WorkflowCenterActionData | undefined,
): Route.ComponentProps {
  return {
    loaderData,
    // The generated props type leaves `actionData` absent rather than
    // `undefined` when no action has run (exactOptionalPropertyTypes).
    ...(actionData === undefined ? {} : { actionData }),
    params: {},
    matches: [
      {
        id: "root",
        params: {},
        pathname: "/",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/protected",
        params: {},
        pathname: "/workflows",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/workflows",
        params: {},
        pathname: "/workflows",
        data: loaderData,
        loaderData,
        handle: undefined,
      },
    ],
  };
}

function renderCenter(
  loaderData: WorkflowCenterData = pageData(),
  actionData: WorkflowCenterActionData | undefined = undefined,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/workflows",
      Component: (): React.ReactElement => (
        <WorkflowCenter {...props(loaderData, actionData)} />
      ),
    },
  ]);
  return render(<Stub initialEntries={["/workflows"]} />);
}

function rowCard(workflowId: string): HTMLElement {
  const card = screen.getByText(`Workflow ${workflowId}`).closest("li");
  if (card === null) throw new Error(`no card for ${workflowId}`);
  return card;
}

describe("Workflow Center page", () => {
  it("lists every run with its deliverable, lifecycle state, and deep link", () => {
    renderCenter();

    expect(
      screen.getByRole("heading", { name: "Workflow Center" }),
    ).not.toBeNull();
    expect(
      screen.getByText(/Track every generation you have started/u),
    ).not.toBeNull();
    const list = screen.getByRole("list", { name: "Workflows" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);

    const failed = rowCard(FAILED_TOF);
    expect(
      within(failed).getByRole("heading", {
        name: "Top-of-funnel ad · run 22222222",
      }),
    ).not.toBeNull();
    expect(within(failed).getByText("failed")).not.toBeNull();
    expect(within(failed).getByText("Retrying")).not.toBeNull();
    expect(
      within(failed).getByText(
        "Failure classification: no_acceptable_candidate",
      ),
    ).not.toBeNull();
    expect(
      within(failed)
        .getByRole("link", { name: "Open run 22222222" })
        .getAttribute("href"),
    ).toBe(`/tof-ad/${FAILED_TOF}`);

    const completed = rowCard(COMPLETED_BOF);
    expect(within(completed).getByText("completed")).not.toBeNull();
    expect(within(completed).queryByText("Retrying")).toBeNull();
    expect(
      within(completed)
        .getByRole("link", { name: "Open run 55555555" })
        .getAttribute("href"),
    ).toBe(`/bof-ad/${COMPLETED_BOF}`);
  });

  it("shows durable progress counts and temporary retention", () => {
    renderCenter();

    const completed = rowCard(COMPLETED_BOF);
    expect(within(completed).getByText("2 · 1 accepted")).not.toBeNull();
    expect(within(completed).getByText("accepted")).not.toBeNull();
    expect(within(completed).getByText("1 Oct 2026, 12:50 UTC")).not.toBeNull();
    expect(within(completed).getByText("1 Sep 2026, 12:50 UTC")).not.toBeNull();

    const running = rowCard(RUNNING_ADVERTORIAL);
    expect(within(running).getByText("1 · 0 accepted")).not.toBeNull();
    expect(within(running).getByText("generating")).not.toBeNull();
    expect(within(running).queryByText("Temporary until")).toBeNull();
    expect(within(running).queryByText("Finished")).toBeNull();
  });

  it("links retry lineage in both directions", () => {
    renderCenter();

    const original = rowCard(FAILED_TOF);
    expect(within(original).getByText(/Retried as/u)).not.toBeNull();
    expect(
      within(original)
        .getByRole("link", { name: "33333333" })
        .getAttribute("href"),
    ).toBe(`/tof-ad/${RETRY_OF_TOF}`);

    const retry = rowCard(RETRY_OF_TOF);
    expect(within(retry).getByText(/Retry of run/u)).not.toBeNull();
    expect(
      within(retry)
        .getByRole("link", { name: "22222222" })
        .getAttribute("href"),
    ).toBe(`/tof-ad/${FAILED_TOF}`);
  });

  it("offers cancellation only while active and retry only when the run's own policy allows it", () => {
    renderCenter();

    const running = rowCard(RUNNING_ADVERTORIAL);
    expect(
      within(running).getByRole("button", { name: "Cancel generation" }),
    ).not.toBeNull();
    expect(
      within(running).queryByRole("button", {
        name: "Retry with the same brief",
      }),
    ).toBeNull();

    const failed = rowCard(FAILED_TOF);
    expect(
      within(failed).getByRole("button", { name: "Retry with the same brief" }),
    ).not.toBeNull();
    expect(
      within(failed).queryByRole("button", { name: "Cancel generation" }),
    ).toBeNull();
    // The hidden fields name the run; the server re-reads its owner and kind.
    const retryForm = within(failed)
      .getByRole("button", { name: "Retry with the same brief" })
      .closest("form");
    expect(
      retryForm?.querySelector<HTMLInputElement>('input[name="workflowId"]')
        ?.value,
    ).toBe(FAILED_TOF);
    expect(
      retryForm?.querySelector<HTMLInputElement>('input[name="intent"]')?.value,
    ).toBe("retry");

    const cancelled = rowCard(CANCELLED_BRIEF);
    expect(
      within(cancelled).queryByRole("button", {
        name: "Retry with the same brief",
      }),
    ).toBeNull();
    expect(
      within(cancelled).getByText(
        /temporary upload, which is bound to one run/u,
      ),
    ).not.toBeNull();

    const completed = rowCard(COMPLETED_BOF);
    expect(within(completed).queryByRole("button")).toBeNull();
  });

  it("shows authored action feedback beside the run it concerns", () => {
    renderCenter(pageData(), {
      success: false,
      intent: "retry",
      workflowId: FAILED_TOF,
      error: "A source on the original run can no longer be re-selected.",
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(
      "A source on the original run can no longer be re-selected.",
    );
    expect(rowCard(FAILED_TOF).contains(alert)).toBe(true);
  });

  it("renders the filters with counts and marks the current one", () => {
    renderCenter(pageData({ filter: "failed", rows: [rows[2]!] }));

    const filters = screen.getByRole("navigation", {
      name: "Workflow filters",
    });
    expect(
      within(filters)
        .getByRole("link", { name: "All (5)" })
        .getAttribute("href"),
    ).toBe("/workflows");
    const failed = within(filters).getByRole("link", { name: "Failed (1)" });
    expect(failed.getAttribute("href")).toBe("/workflows?status=failed");
    expect(failed.getAttribute("aria-current")).toBe("page");
    expect(
      within(filters)
        .getByRole("link", { name: "Retrying (1)" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("explains an empty Workflow Center and points at every deliverable workspace", () => {
    renderCenter(
      pageData({
        filter: "failed",
        rows: [],
        counts: { ...counts, all: 0 },
      }),
    );

    expect(screen.getByText(/No generation runs yet/u)).not.toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "Workflow filters" }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Creator brief" }).getAttribute("href"),
    ).toBe("/creator-brief");
    expect(
      screen
        .getByRole("link", { name: "Bottom-of-funnel ad" })
        .getAttribute("href"),
    ).toBe("/bof-ad");
  });

  it("names the filter when a filtered view is empty", () => {
    renderCenter(pageData({ filter: "cancelled", rows: [] }));

    expect(screen.getByText("No cancelled runs.")).not.toBeNull();
  });

  it("polls while any listed run is active and rests once all are terminal", () => {
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    renderCenter();
    expect(setIntervalSpy).toHaveBeenCalled();
    cleanup();

    setIntervalSpy.mockClear();
    renderCenter(
      pageData({
        filter: "completed",
        rows: [rows[4]!],
      }),
    );
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Workflow Center · Beauty Co. Creative Workspace" },
    ]);
    const routeHeaders = headers({
      loaderHeaders: new Headers(),
      parentHeaders: new Headers(),
      actionHeaders: new Headers(),
      errorHeaders: undefined,
    });
    expect(routeHeaders["Cache-Control"]).toBe("private, no-store");
  });
});

function loaderArgs(url: string): Parameters<typeof loader>[0] {
  const context = new RouterContextProvider();
  return {
    request: new Request(url),
    params: {},
    url: new URL(url),
    pattern: "/workflows",
    context,
  };
}

describe("Workflow Center loader", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(auth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.loadWorkflowCenter.mockReset().mockResolvedValue(pageData());
  });

  it("reads the owner-scoped list for the requested filter", async () => {
    const result = await loader(
      loaderArgs("https://example.com/workflows?status=active"),
    );

    expect(result).toEqual(pageData());
    expect(mocks.loadWorkflowCenter).toHaveBeenCalledWith({}, auth, "active");
  });

  it("defaults to every run when no filter is asked for", async () => {
    await loader(loaderArgs("https://example.com/workflows"));

    expect(mocks.loadWorkflowCenter).toHaveBeenCalledWith({}, auth, "all");
  });

  it("refuses a filter outside the vocabulary before reading anything", async () => {
    await expect(
      loader(loaderArgs("https://example.com/workflows?status=bogus")),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.loadWorkflowCenter).not.toHaveBeenCalled();
  });
});

function actionArgs(
  form: Record<string, string>,
  url = "https://example.com/workflows",
): Parameters<typeof action>[0] {
  const body = new URLSearchParams(form);
  return {
    request: new Request(url, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }),
    params: {},
    url: new URL(url),
    pattern: "/workflows",
    context: new RouterContextProvider(),
  };
}

describe("Workflow Center action", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(auth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.loadOwnedWorkflowSummary.mockReset();
    mocks.requestGenerationCancellation
      .mockReset()
      .mockResolvedValue(undefined);
    mocks.retryTextDeliverableGeneration.mockReset();
    mocks.retryAdGeneration.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
  });

  it("cancels an owned run through the shared lifecycle and returns to the same view", async () => {
    mocks.loadOwnedWorkflowSummary.mockResolvedValue({
      id: RUNNING_ADVERTORIAL,
      deliverableKind: "advertorial",
      status: "running",
    });

    const result = await action(
      actionArgs(
        { intent: "cancel", workflowId: RUNNING_ADVERTORIAL },
        "https://example.com/workflows?status=active",
      ),
    );

    expect(mocks.loadOwnedWorkflowSummary).toHaveBeenCalledWith(
      {},
      auth,
      RUNNING_ADVERTORIAL,
    );
    expect(mocks.requestGenerationCancellation).toHaveBeenCalledWith(
      {},
      {
        workflowId: RUNNING_ADVERTORIAL,
        cancellationActorUserId: auth.userId,
        now: expect.any(Date),
      },
    );
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(302);
      expect(result.headers.get("Location")).toBe("/workflows?status=active");
      expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });

  it("retries a text run through its own feature and lands on the fresh run", async () => {
    mocks.loadOwnedWorkflowSummary.mockResolvedValue({
      id: CANCELLED_BRIEF,
      deliverableKind: "creator_brief",
      status: "cancelled",
    });
    mocks.retryTextDeliverableGeneration.mockResolvedValue({
      workflowId: "66666666-6666-4666-8666-666666666666",
      launchOutboxEventId: "77777777-7777-4777-8777-777777777777",
    });

    const result = await action(
      actionArgs({ intent: "retry", workflowId: CANCELLED_BRIEF }),
    );

    expect(mocks.retryTextDeliverableGeneration).toHaveBeenCalledWith(
      {},
      auth,
      "creator_brief",
      CANCELLED_BRIEF,
      expect.any(Date),
    );
    expect(mocks.retryAdGeneration).not.toHaveBeenCalled();
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
    if (result instanceof Response) {
      expect(result.headers.get("Location")).toBe(
        "/creator-brief/66666666-6666-4666-8666-666666666666",
      );
    } else {
      throw new Error("expected a redirect");
    }
  });

  it("retries an ad run through the ad feature", async () => {
    mocks.loadOwnedWorkflowSummary.mockResolvedValue({
      id: FAILED_TOF,
      deliverableKind: "tof_ad",
      status: "failed",
    });
    mocks.retryAdGeneration.mockResolvedValue({
      workflowId: RETRY_OF_TOF,
      launchOutboxEventId: "77777777-7777-4777-8777-777777777777",
    });

    const result = await action(
      actionArgs({ intent: "retry", workflowId: FAILED_TOF }),
    );

    expect(mocks.retryAdGeneration).toHaveBeenCalledWith(
      {},
      auth,
      "tof_ad",
      FAILED_TOF,
      expect.any(Date),
    );
    expect(mocks.retryTextDeliverableGeneration).not.toHaveBeenCalled();
    if (result instanceof Response) {
      expect(result.headers.get("Location")).toBe(`/tof-ad/${RETRY_OF_TOF}`);
    } else {
      throw new Error("expected a redirect");
    }
  });

  it("returns a retry refusal as authored 409 feedback naming the run", async () => {
    mocks.loadOwnedWorkflowSummary.mockResolvedValue({
      id: FAILED_TOF,
      deliverableKind: "tof_ad",
      status: "failed",
    });
    mocks.retryAdGeneration.mockRejectedValue(
      new Response("Only a failed or cancelled run can be retried.", {
        status: 409,
      }),
    );

    const result = await action(
      actionArgs({ intent: "retry", workflowId: FAILED_TOF }),
    );

    expect(result instanceof Response).toBe(false);
    if (!(result instanceof Response)) {
      expect(result.init?.status).toBe(409);
      expect(result.data).toEqual({
        success: false,
        intent: "retry",
        workflowId: FAILED_TOF,
        error: "Only a failed or cancelled run can be retried.",
      });
    }
    expect(mocks.dispatchImmediateGenerationLaunch).not.toHaveBeenCalled();
  });

  it("lets a real retry failure surface instead of masking it as feedback", async () => {
    mocks.loadOwnedWorkflowSummary.mockResolvedValue({
      id: FAILED_TOF,
      deliverableKind: "tof_ad",
      status: "failed",
    });
    mocks.retryAdGeneration.mockRejectedValue(
      new Error("database unavailable"),
    );

    await expect(
      action(actionArgs({ intent: "retry", workflowId: FAILED_TOF })),
    ).rejects.toThrow("database unavailable");
  });

  it("answers another owner's run or a malformed id with the same 404", async () => {
    mocks.loadOwnedWorkflowSummary.mockRejectedValue(
      new Response("Generation workflow not found.", { status: 404 }),
    );
    await expect(
      action(actionArgs({ intent: "cancel", workflowId: COMPLETED_BOF })),
    ).rejects.toMatchObject({ status: 404 });

    mocks.loadOwnedWorkflowSummary.mockReset();
    await expect(
      action(actionArgs({ intent: "cancel", workflowId: "not-a-uuid" })),
    ).rejects.toMatchObject({ status: 404 });
    expect(mocks.loadOwnedWorkflowSummary).not.toHaveBeenCalled();
    expect(mocks.requestGenerationCancellation).not.toHaveBeenCalled();
  });

  it("refuses an unsupported intent before touching any run", async () => {
    const result = await action(
      actionArgs({ intent: "promote", workflowId: COMPLETED_BOF }),
    );

    expect(result instanceof Response).toBe(false);
    if (!(result instanceof Response)) {
      expect(result.init?.status).toBe(400);
      expect(result.data).toMatchObject({ success: false, workflowId: null });
    }
    expect(mocks.loadOwnedWorkflowSummary).not.toHaveBeenCalled();
  });
});
