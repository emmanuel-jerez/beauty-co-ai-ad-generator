// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { GenerationRequestFormRefusal } from "~/lib/generation/request-refusal.server";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  commitGenerationRequest: vi.fn(),
  searchGenerationLibrary: vi.fn(),
  dispatchImmediateGenerationLaunch: vi.fn(),
  loadGenerationWorkspace: vi.fn(),
  getStoragePolicy: vi.fn(),
  waitUntil: vi.fn(),
  logFailure: vi.fn(),
}));

vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: vi.fn(),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("~/lib/observability/failure-log.server", () => ({
  logFailure: mocks.logFailure,
}));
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
vi.mock("~/lib/generation/workspace.server", () => ({
  loadGenerationWorkspace: mocks.loadGenerationWorkspace,
}));
vi.mock("~/lib/storage/storage-policy.server", () => ({
  getStoragePolicy: mocks.getStoragePolicy,
}));

const {
  default: AdvertorialWorkspace,
  action,
  headers,
  loader,
  meta,
} = await import("./advertorial");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => cleanup());

const loaderData: LoaderData = {
  canConfigureGeneration: false,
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
      status: "failed",
      failureCode: "no_acceptable_candidate",
      createdAt: new Date("2026-08-31T12:00:00.000Z"),
    },
  ],
  upload: {
    allowedContentTypes: ["image/png", "image/webp"],
    maximumSizeInBytes: 1024,
  },
};

interface MissingWorkspaceCase {
  readonly kind: string;
  readonly data: LoaderData;
}

const missingWorkspaceCases: readonly MissingWorkspaceCase[] = [
  { kind: "product", data: { ...loaderData, products: [] } },
  { kind: "audience", data: { ...loaderData, audiences: [] } },
  { kind: "funnel", data: { ...loaderData, funnels: [] } },
];

function renderWorkspace(
  data: LoaderData = loaderData,
  stubAction: () => unknown = () => null,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/advertorial",
      Component: AdvertorialWorkspace,
      loader: () => data,
      action: stubAction,
    },
  ]);
  return render(<Stub initialEntries={["/advertorial"]} />);
}

describe("advertorial workspace page", () => {
  it("renders the structured §7.1 brief fields and source pickers", async () => {
    renderWorkspace();

    expect(
      await screen.findByRole("heading", { name: "Advertorial" }),
    ).not.toBeNull();
    for (const label of [
      "Angle",
      "Offer (optional)",
      "Structure (optional)",
      "Target word count (optional)",
      "Supporting claims (one per line)",
      "Restrictions (one per line)",
      "Product",
      "Audience",
      "Funnel",
      "Search the Library",
      "Pasted reference text (optional)",
    ]) {
      expect(screen.getByLabelText(label)).not.toBeNull();
    }
    expect(screen.getByText("Approved benchmark.png")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Add temporary.png" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Generate advertorial" }),
    ).not.toBeNull();
    const generate = screen.getByRole("button", {
      name: "Generate advertorial",
    });
    expect(generate).toBeInstanceOf(HTMLButtonElement);
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the advertorial generation button");
    }
    expect(generate.disabled).toBe(false);
  });

  it.each(missingWorkspaceCases)(
    "explains a missing $kind and prevents a futile request",
    async ({ kind, data }) => {
      const { container } = renderWorkspace(data);
      await screen.findByRole("heading", { name: "Advertorial" });

      const status = screen.getByRole("status", {
        name: "Generation setup required",
      });
      expect(status.textContent).toContain(`an active ${kind}`);
      expect(
        screen.getByText(
          "Ask an administrator to add the missing configuration.",
        ),
      ).not.toBeNull();
      expect(
        screen.queryByRole("link", { name: "Open generation configuration" }),
      ).toBeNull();
      const generate = screen.getByRole("button", {
        name: "Generate advertorial",
      });
      expect(generate).toBeInstanceOf(HTMLButtonElement);
      if (!(generate instanceof HTMLButtonElement)) {
        throw new Error("expected the advertorial generation button");
      }
      expect(generate.disabled).toBe(true);
      const requestForm = generate.form;
      if (requestForm === null) throw new Error("expected the request form");
      expect(
        status.compareDocumentPosition(requestForm) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(container.querySelector("form form")).toBeNull();
    },
  );

  it("links an administrator directly to generation configuration when setup is incomplete", async () => {
    renderWorkspace({
      ...loaderData,
      products: [],
      canConfigureGeneration: true,
    });
    await screen.findByRole("heading", { name: "Advertorial" });

    expect(
      screen
        .getByRole("link", { name: "Open generation configuration" })
        .getAttribute("href"),
    ).toBe("/generation/configuration");
    expect(screen.queryByText(/Ask an administrator/u)).toBeNull();
  });

  it("keeps the source picker's search form outside the request form", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Advertorial" });

    expect(container.querySelector("form form")).toBeNull();
    const commitButton = screen.getByRole("button", {
      name: "Generate advertorial",
    });
    if (!(commitButton instanceof HTMLButtonElement)) {
      throw new Error("expected the advertorial generation button");
    }
    // The primary action closes the sequence after the sibling source picker,
    // so it sits outside the form and names it through the form attribute.
    const requestForm = commitButton.form;
    if (requestForm === null) throw new Error("expected the request form");
    expect(requestForm.id).toBe("advertorial-request");
    expect(commitButton.closest("form")).toBeNull();
    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(sourcesInput.form).toBe(requestForm);
    expect(
      screen.getByLabelText("Search the Library").closest("form"),
    ).not.toBe(requestForm);
  });

  it("adds a Library source to the hidden submission with its chosen purpose", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Advertorial" });

    fireEvent.change(
      screen.getByLabelText("Purpose for Approved benchmark.png"),
      { target: { value: "supporting_material" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Add Approved benchmark.png" }),
    );

    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(JSON.parse(sourcesInput.value)).toEqual([
      {
        kind: "library_reference",
        assetId: "22222222-2222-4222-8222-222222222222",
        purpose: "supporting_material",
        selectionMethod: "exact",
      },
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Approved benchmark.png" }),
    );
    const cleared = container.querySelector('input[name="sources"]');
    if (!(cleared instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(JSON.parse(cleared.value)).toEqual([]);
  });

  it("lists the deliverable's recent runs with durable status", async () => {
    renderWorkspace();
    await screen.findByRole("heading", { name: "Recent advertorial runs" });
    const link = screen.getByRole("link", { name: /Run 11111111/u });
    expect(link.getAttribute("href")).toBe(
      "/advertorial/11111111-1111-4111-8111-111111111111",
    );
    expect(link.textContent).toContain("Failed");
    expect(link.textContent).not.toContain("failed");
  });

  it("renders authored commit feedback with its bounded field issues", async () => {
    renderWorkspace(loaderData, () => ({
      success: false,
      intent: "start",
      error: "The advertorial request was not committed.",
      issues: ["targetWordCount: too small"],
    }));
    await screen.findByRole("heading", { name: "Advertorial" });

    fireEvent.change(screen.getByLabelText("Angle"), {
      target: { value: "The barrier story" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Generate advertorial" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "The advertorial request was not committed.",
    );
    // Issues are named by the field's visible label, repeated in the brief
    // step, and the first refused field receives focus.
    expect(alert.textContent).toContain(
      "Target word count (optional): too small",
    );
    expect(alert.textContent).not.toContain("targetWordCount");
    const target = screen.getByLabelText("Target word count (optional)");
    expect(document.activeElement).toBe(target);
    const briefStep = document.getElementById("advertorial-request-step-brief");
    expect(briefStep?.textContent).toContain("Needs attention");
    expect(briefStep?.textContent).toContain(
      "Target word count (optional): too small",
    );
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Advertorial · Beauty Co. Creative Workspace" },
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
  userId: "44444444-4444-4444-8444-444444444444",
  clerkUserId: "user_example",
  clerkSessionId: "sess_example",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};

function actionArgs(form: FormData): Parameters<typeof action>[0] {
  const url = new URL("https://example.test/advertorial");
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: {},
    url,
    pattern: "/advertorial",
    context: new RouterContextProvider(),
  };
}

function loaderArgs(): Parameters<typeof loader>[0] {
  const url = new URL("https://example.test/advertorial");
  return {
    request: new Request(url),
    params: {},
    url,
    pattern: "/advertorial",
    context: new RouterContextProvider(),
  };
}

function startForm(entries: Record<string, string>): FormData {
  const form = new FormData();
  form.set("intent", "start");
  form.set("productId", "11111111-1111-4111-8111-111111111111");
  form.set("audienceId", "22222222-2222-4222-8222-222222222222");
  form.set("funnelId", "33333333-3333-4333-8333-333333333333");
  form.set("sources", "[]");
  form.set("angle", "The barrier story");
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function statusOf(result: Awaited<ReturnType<typeof action>>): number | null {
  if (result instanceof Response) return result.status;
  if (typeof result.init === "number") return result.init;
  return result.init?.status ?? null;
}

describe("advertorial route action", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.commitGenerationRequest.mockReset();
    mocks.searchGenerationLibrary.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
    mocks.waitUntil.mockReset();
    mocks.logFailure.mockReset();
  });

  it("commits the structured brief and redirects to the new run", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });

    const result = await action(
      actionArgs(
        startForm({
          supportingClaims: "Supports the skin barrier",
          restrictions: "No medical outcomes",
        }),
      ),
    );

    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        "/advertorial/55555555-5555-4555-8555-555555555555",
      );
    }
    expect(mocks.commitGenerationRequest).toHaveBeenCalledWith(
      {},
      actionAuth,
      expect.objectContaining({
        briefContext: expect.objectContaining({
          deliverableKind: "advertorial",
          angle: "The barrier story",
          supportingClaims: ["Supports the skin barrier"],
          restrictions: ["No medical outcomes"],
        }),
        sources: [],
      }),
      expect.any(Date),
    );
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
  });

  it("returns authored 400 feedback with field issues for an invalid brief", async () => {
    const form = startForm({ targetWordCount: "10" });
    const result = await action(actionArgs(form));

    expect(statusOf(result)).toBe(400);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.error).toContain("advertorial request");
        expect(result.data.issues?.[0]).toMatch(/targetWordCount/u);
      }
    }
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it("returns authored 400 feedback for malformed sources JSON", async () => {
    const result = await action(actionArgs(startForm({ sources: "{" })));
    expect(statusOf(result)).toBe(400);
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "stale governed context",
      message: "Product, audience, and funnel must still be active.",
      issue: "productId: must still be active",
    },
    {
      name: "stale source",
      message: "A selected source is no longer eligible for generation.",
      issue: "sources: includes a source that is no longer eligible",
    },
  ])("returns $name as authored 409 field feedback", async (refusal) => {
    mocks.commitGenerationRequest.mockRejectedValue(
      new GenerationRequestFormRefusal(refusal.message, {
        status: 409,
        issues: [refusal.issue],
      }),
    );

    const result = await action(actionArgs(startForm({})));

    expect(statusOf(result)).toBe(409);
    if (!(result instanceof Response)) {
      expect(result.data).toEqual({
        success: false,
        intent: "start",
        error:
          "The advertorial request was not committed. Check the affected fields and try again.",
        issues: [refusal.issue],
      });
    }
    expect(mocks.dispatchImmediateGenerationLaunch).not.toHaveBeenCalled();
  });

  it("answers a search intent from the authorized retrieval boundary", async () => {
    mocks.searchGenerationLibrary.mockResolvedValue([
      { assetId: "a1", name: "Approved benchmark.png", score: 0.92 },
    ]);
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "hydrating serum benchmark");

    const result = await action(actionArgs(form));
    expect(statusOf(result)).toBe(null);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(true);
    }
  });

  it("degrades an unavailable search to authored 503 feedback", async () => {
    mocks.searchGenerationLibrary.mockRejectedValue(new Error("offline"));
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "hydrating serum benchmark");

    const result = await action(actionArgs(form));
    expect(statusOf(result)).toBe(503);
  });

  it("rethrows an authorization Response from the search boundary", async () => {
    mocks.searchGenerationLibrary.mockRejectedValue(
      new Response("Creator access is required.", { status: 403 }),
    );
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "hydrating serum benchmark");

    await expect(action(actionArgs(form))).rejects.toMatchObject({
      status: 403,
    });
  });

  it("keeps the commit durable when immediate dispatch degrades", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });
    mocks.dispatchImmediateGenerationLaunch.mockRejectedValue(
      new Error("queue offline"),
    );

    const result = await action(actionArgs(startForm({})));
    expect(statusOf(result)).toBe(303);
    const background: unknown = mocks.waitUntil.mock.calls[0]?.[0];
    expect(background).toBeInstanceOf(Promise);
    await background;
    expect(mocks.logFailure).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "generation/request-launch" }),
    );
  });

  it("keeps the commit durable when background registration is unavailable", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });
    mocks.waitUntil.mockImplementation(() => {
      throw new Error("no request context");
    });

    const result = await action(actionArgs(startForm({})));
    expect(statusOf(result)).toBe(303);
    expect(mocks.logFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: "request-scoped background registration was unavailable",
      }),
    );
  });

  it("lets a real failure surface instead of masking it as feedback", async () => {
    mocks.commitGenerationRequest.mockRejectedValue(new Error("database down"));
    await expect(action(actionArgs(startForm({})))).rejects.toThrow(
      "database down",
    );
  });
});

describe("advertorial route loader", () => {
  it("filters the shared workspace read to this deliverable's runs", async () => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.loadGenerationWorkspace.mockReset().mockResolvedValue({
      canConfigureGeneration: false,
      products: loaderData.products,
      audiences: loaderData.audiences,
      funnels: loaderData.funnels,
      library: loaderData.library,
      workflowInputs: loaderData.workflowInputs,
      recentWorkflows: [
        ...loaderData.recentWorkflows,
        {
          id: "99999999-9999-4999-8999-999999999999",
          deliverableKind: "tof_ad",
          status: "running",
          failureCode: null,
          createdAt: new Date("2026-08-31T13:00:00.000Z"),
        },
      ],
    });
    mocks.getStoragePolicy.mockReset().mockReturnValue({
      allowedContentTypes: ["image/png", "image/webp"],
      maximumUploadSizeInBytes: 1024,
    });

    const data = await loader(loaderArgs());
    expect(data.recentWorkflows).toHaveLength(1);
    expect(data.recentWorkflows[0]?.deliverableKind).toBe("advertorial");
    expect(data.upload.maximumSizeInBytes).toBe(1024);
  });
});
