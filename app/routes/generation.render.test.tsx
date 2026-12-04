// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z, ZodError } from "zod";

import type { Route } from "./+types/generation";
import type { AccessAuthContext } from "~/lib/auth/auth.types";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  commitGenerationRequest: vi.fn(),
  searchGenerationLibrary: vi.fn(),
  dispatchImmediateGenerationLaunch: vi.fn(),
}));

vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: vi.fn(),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("~/lib/generation/launch-dispatch.server", () => ({
  dispatchImmediateGenerationLaunch: mocks.dispatchImmediateGenerationLaunch,
}));
vi.mock("~/lib/auth/access-scopes.server", () => ({
  requireAccessAuth: mocks.requireAccessAuth,
}));
vi.mock("~/lib/db/client.server", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("~/lib/generation/request.server", () => ({
  commitGenerationRequest: mocks.commitGenerationRequest,
}));
vi.mock("~/lib/generation/search.server", () => ({
  searchGenerationLibrary: mocks.searchGenerationLibrary,
}));

const {
  default: GenerationWorkspace,
  headers,
  action,
  generationActionErrorStatus,
} = await import("./generation");

afterEach(() => cleanup());

const loaderData: Route.ComponentProps["loaderData"] = {
  canConfigureGeneration: true,
  products: [{ id: "product-1", name: "Neck Cream" }],
  audiences: [{ id: "audience-1", name: "Women 40+" }],
  funnels: [{ id: "funnel-1", name: "Shop", destination: "Storefront" }],
  library: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Approved benchmark.png",
      checksumSha256: "a".repeat(64),
    },
  ],
  workflowInputs: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      name: "temporary.png",
      processingStatus: "ready",
      checksumSha256: "b".repeat(64),
    },
  ],
  recentWorkflows: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      deliverableKind: "advertorial",
      status: "running",
      failureCode: null,
      createdAt: new Date("2026-08-31T12:00:00.000Z"),
    },
  ],
  upload: {
    allowedContentTypes: ["image/png", "image/webp"],
    maximumSizeInBytes: 1024,
  },
};

const startFeedback: NonNullable<Route.ComponentProps["actionData"]> = {
  success: false,
  intent: "start",
  error: "Test-only action feedback.",
};

function props(
  actionData: NonNullable<Route.ComponentProps["actionData"]> = startFeedback,
  data: Route.ComponentProps["loaderData"] = loaderData,
): Route.ComponentProps {
  return {
    loaderData: data,
    actionData,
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
        pathname: "/generation",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/generation",
        params: {},
        pathname: "/generation",
        data,
        loaderData: data,
        handle: undefined,
      },
    ],
  };
}

function renderWorkspace(
  actionData: NonNullable<Route.ComponentProps["actionData"]> = startFeedback,
  data: Route.ComponentProps["loaderData"] = loaderData,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/generation",
      Component: (): React.ReactElement => (
        <GenerationWorkspace {...props(actionData, data)} />
      ),
    },
  ]);
  return render(<Stub initialEntries={["/generation"]} />);
}

describe("shared generation workspace", () => {
  it("renders governed context, exact sources, temporary uploads, and durable history", () => {
    renderWorkspace();

    expect(
      screen.getByRole("heading", { name: "Legacy generation editor" }),
    ).not.toBeNull();
    expect(screen.getByText("Approved benchmark.png")).not.toBeNull();
    expect(screen.getByText(/temporary\.png · ready/u)).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Start generation run" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Configure generation" })
        .getAttribute("href"),
    ).toBe("/generation/configuration");
    expect(
      screen
        .getByRole("link", { name: /Advertorialrunning/u })
        .getAttribute("href"),
    ).toBe("/generation/11111111-1111-4111-8111-111111111111");
  });

  it("adds and removes a selected exact Library source", () => {
    renderWorkspace();

    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0]!);
    expect(
      screen.getByText("library_reference · benchmark_reference"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(
      screen.queryByText("library_reference · benchmark_reference"),
    ).toBeNull();
  });

  it("does not duplicate one exact asset selection", () => {
    renderWorkspace();
    const add = screen.getAllByRole("button", { name: "Add" })[0];
    if (add === undefined) throw new Error("expected Library add button");

    fireEvent.click(add);
    fireEvent.click(add);

    expect(
      screen.getAllByText("library_reference · benchmark_reference"),
    ).toHaveLength(1);
  });

  it("hides admin controls and disables unfinished uploads", () => {
    const existingUpload = loaderData.workflowInputs[0];
    if (existingUpload === undefined)
      throw new Error("expected upload fixture");
    renderWorkspace(startFeedback, {
      ...loaderData,
      canConfigureGeneration: false,
      workflowInputs: [
        {
          ...existingUpload,
          processingStatus: "processing",
        },
      ],
    });

    expect(
      screen.queryByRole("link", { name: "Configure generation" }),
    ).toBeNull();
    const disabledAdd = screen.getAllByRole("button", { name: "Add" })[1];
    expect(disabledAdd).toBeInstanceOf(HTMLButtonElement);
    if (!(disabledAdd instanceof HTMLButtonElement)) {
      throw new Error("expected upload add button");
    }
    expect(disabledAdd.disabled).toBe(true);
  });

  it("switches among bounded deliverable brief shapes", () => {
    renderWorkspace();

    fireEvent.click(screen.getByRole("button", { name: "Creator brief" }));
    const brief = screen.getByLabelText(
      "Shared-kernel structured brief (JSON)",
    );
    expect(brief).toBeInstanceOf(HTMLTextAreaElement);
    if (!(brief instanceof HTMLTextAreaElement))
      throw new Error("expected brief textarea");
    expect(brief.value).toContain('"deliverableKind": "creator_brief"');

    fireEvent.click(screen.getByRole("button", { name: "Top-of-funnel ad" }));
    expect(brief.value).toContain('"deliverableKind": "tof_ad"');
    fireEvent.click(
      screen.getByRole("button", { name: "Bottom-of-funnel ad" }),
    );
    expect(brief.value).toContain('"deliverableKind": "bof_ad"');
  });

  it("never permits shared caching", () => {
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
  userId: "44444444-4444-4444-8444-444444444444",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};

function actionArgs(form: FormData): Parameters<typeof action>[0] {
  const url = new URL("https://example.test/generation");
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: {},
    url,
    pattern: "/generation",
    context: new RouterContextProvider(),
  };
}

function startForm(sources: string, briefContext: string): FormData {
  const form = new FormData();
  form.set("intent", "start");
  form.set("productId", "11111111-1111-4111-8111-111111111111");
  form.set("audienceId", "22222222-2222-4222-8222-222222222222");
  form.set("funnelId", "33333333-3333-4333-8333-333333333333");
  form.set("sources", sources);
  form.set("briefContext", briefContext);
  return form;
}

function statusOf(result: Awaited<ReturnType<typeof action>>): number | null {
  if (result instanceof Response) return result.status;
  if (typeof result.init === "number") return result.init;
  return result.init?.status ?? null;
}

function zodFailure(): ZodError {
  const parsed = z.string().safeParse(42);
  if (parsed.success) throw new Error("expected a Zod failure");
  return parsed.error;
}

describe("generation action error classification", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.commitGenerationRequest.mockReset();
    mocks.searchGenerationLibrary.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      failed: 0,
    });
  });

  it("commits, hands launch to the immediate dispatch lane, and redirects", async () => {
    mocks.commitGenerationRequest.mockResolvedValueOnce({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });

    const result = await action(actionArgs(startForm("[]", "{}")));

    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) throw new Error("expected a redirect");
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe(
      "/generation/55555555-5555-4555-8555-555555555555",
    );
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
  });

  it("treats only form and schema errors as recoverable submissions", () => {
    expect(generationActionErrorStatus(zodFailure())).toBe(400);
    expect(generationActionErrorStatus(new Error("database offline"))).toBe(
      null,
    );
  });

  it("returns 400 for a malformed start submission without committing", async () => {
    const result = await action(actionArgs(startForm("{", "{}")));

    expect(statusOf(result)).toBe(400);
    if (result instanceof Response) throw new Error("expected form feedback");
    expect(result.data.success).toBe(false);
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it("rethrows an unrecognized start failure instead of reporting a 400", async () => {
    mocks.commitGenerationRequest.mockRejectedValueOnce(
      new Error("database offline"),
    );

    await expect(action(actionArgs(startForm("[]", "{}")))).rejects.toThrow(
      "database offline",
    );
  });

  it("classifies invalid search queries apart from unavailable search", async () => {
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "");

    mocks.searchGenerationLibrary.mockRejectedValueOnce(zodFailure());
    const invalid = await action(actionArgs(form));
    expect(statusOf(invalid)).toBe(400);

    const errorLog = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.searchGenerationLibrary.mockRejectedValueOnce(
      new Error("retrieval gateway offline"),
    );
    const degraded = await action(actionArgs(form));
    expect(statusOf(degraded)).toBe(503);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("[generation/library-search]"),
    );
    errorLog.mockRestore();
  });
});
