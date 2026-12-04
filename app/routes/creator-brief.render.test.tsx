// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RouterContextProvider, createRoutesStub } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";

const mocks = vi.hoisted(() => ({
  requireAccessAuth: vi.fn(),
  getDatabase: vi.fn(),
  commitGenerationRequest: vi.fn(),
  searchGenerationLibrary: vi.fn(),
  dispatchImmediateGenerationLaunch: vi.fn(),
  loadGenerationWorkspace: vi.fn(),
  getStoragePolicy: vi.fn(),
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
vi.mock("~/lib/generation/workspace.server", () => ({
  loadGenerationWorkspace: mocks.loadGenerationWorkspace,
}));
vi.mock("~/lib/storage/storage-policy.server", () => ({
  getStoragePolicy: mocks.getStoragePolicy,
}));

const {
  default: CreatorBriefWorkspace,
  action,
  headers,
  meta,
} = await import("./creator-brief");
type LoaderData = import("./creator-brief").CreatorBriefWorkspaceData;

afterEach(() => cleanup());

const loaderData: LoaderData = {
  canConfigureGeneration: false,
  products: [{ id: "product-1", name: "Neck Cream" }],
  audiences: [{ id: "audience-1", name: "Women 40+" }],
  funnels: [{ id: "funnel-1", name: "Shop", destination: "Storefront" }],
  library: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Approved product shot.png",
      checksumSha256: "a".repeat(64),
    },
  ],
  workflowInputs: [],
  recentWorkflows: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      deliverableKind: "creator_brief",
      status: "completed",
      failureCode: null,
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
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/creator-brief",
      Component: CreatorBriefWorkspace,
      loader: () => data,
      action: () => null,
    },
  ]);
  return render(<Stub initialEntries={["/creator-brief"]} />);
}

describe("creator-brief workspace page", () => {
  it("renders the structured §7.3 brief fields including the deadline", async () => {
    const { container } = renderWorkspace();

    expect(
      await screen.findByRole("heading", { name: "Creator brief" }),
    ).not.toBeNull();
    for (const label of [
      "Angle",
      "Platform",
      "Deliverable format",
      "Target duration (seconds)",
      "Deadline",
      "Talking points (one per line)",
      "Required shots (one per line)",
      "Required claims (one per line)",
      "Prohibited claims (one per line)",
      "Call to action",
      "Search the Library",
    ]) {
      expect(screen.getByLabelText(label)).not.toBeNull();
    }
    const deadline = screen.getByLabelText("Deadline");
    if (!(deadline instanceof HTMLInputElement)) {
      throw new Error("expected the deadline input");
    }
    expect(deadline.type).toBe("datetime-local");
    // The zone-less wall-clock value never submits; the browser converts it
    // to an instant in its own zone and submits that as deadlineAt.
    expect(deadline.getAttribute("name")).toBeNull();
    const hiddenDeadline = container.querySelector('input[name="deadlineAt"]');
    if (!(hiddenDeadline instanceof HTMLInputElement)) {
      throw new Error("expected the hidden deadlineAt input");
    }
    expect(hiddenDeadline.value).toBe("");
    fireEvent.change(deadline, { target: { value: "2026-09-20T09:00" } });
    expect(hiddenDeadline.value).toBe(
      new Date("2026-09-20T09:00").toISOString(),
    );
    expect(hiddenDeadline.value.endsWith("Z")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Generate creator brief" }),
    ).not.toBeNull();
    const generate = screen.getByRole("button", {
      name: "Generate creator brief",
    });
    expect(generate).toBeInstanceOf(HTMLButtonElement);
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the creator-brief generation button");
    }
    expect(generate.disabled).toBe(false);
  });

  it.each(missingWorkspaceCases)(
    "explains a missing $kind and prevents a futile request",
    async ({ kind, data }) => {
      renderWorkspace(data);
      await screen.findByRole("heading", { name: "Creator brief" });

      expect(
        screen.getByRole("status", { name: "Generation setup required" })
          .textContent,
      ).toContain(`an active ${kind}`);
      expect(
        screen.getByText(
          "Ask an administrator to add the missing configuration.",
        ),
      ).not.toBeNull();
      expect(
        screen.queryByRole("link", { name: "Open generation configuration" }),
      ).toBeNull();
      const generate = screen.getByRole("button", {
        name: "Generate creator brief",
      });
      expect(generate).toBeInstanceOf(HTMLButtonElement);
      if (!(generate instanceof HTMLButtonElement)) {
        throw new Error("expected the creator-brief generation button");
      }
      expect(generate.disabled).toBe(true);
    },
  );

  it("links an administrator directly to generation configuration when setup is incomplete", async () => {
    renderWorkspace({
      ...loaderData,
      audiences: [],
      canConfigureGeneration: true,
    });
    await screen.findByRole("heading", { name: "Creator brief" });

    expect(
      screen
        .getByRole("link", { name: "Open generation configuration" })
        .getAttribute("href"),
    ).toBe("/generation/configuration");
    expect(screen.queryByText(/Ask an administrator/u)).toBeNull();
  });

  it("keeps the source picker's search form outside the request form", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Creator brief" });

    expect(container.querySelector("form form")).toBeNull();
    const commitButton = screen.getByRole("button", {
      name: "Generate creator brief",
    });
    if (!(commitButton instanceof HTMLButtonElement)) {
      throw new Error("expected the creator-brief generation button");
    }
    // The primary action closes the sequence after the sibling source picker,
    // so it sits outside the form and names it through the form attribute.
    const requestForm = commitButton.form;
    if (requestForm === null) throw new Error("expected the request form");
    expect(requestForm.id).toBe("creator-brief-request");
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

  it("defaults a Library selection to the product-visual purpose", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Creator brief" });

    fireEvent.click(
      screen.getByRole("button", { name: "Add Approved product shot.png" }),
    );
    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(JSON.parse(sourcesInput.value)).toEqual([
      {
        kind: "library_reference",
        assetId: "22222222-2222-4222-8222-222222222222",
        purpose: "product_visual",
        selectionMethod: "exact",
      },
    ]);
  });

  it("links recent creator-brief runs to their deliverable path", async () => {
    renderWorkspace();
    await screen.findByRole("heading", { name: "Recent creator brief runs" });
    expect(
      screen.getByRole("link", { name: /Run 11111111/u }).getAttribute("href"),
    ).toBe("/creator-brief/11111111-1111-4111-8111-111111111111");
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Creator brief · Beauty Co. Creative Workspace" },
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
  const url = new URL("https://example.test/creator-brief");
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: {},
    url,
    pattern: "/creator-brief",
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
  form.set("angle", "Morning routine reset");
  form.set("platform", "Instagram");
  form.set("targetDurationSeconds", "45");
  form.set("deliverableFormat", "Vertical video");
  form.set("deadlineAt", "2026-09-20T09:00:00.000Z");
  form.set("talkingPoints", "Open on the morning problem");
  form.set("callToAction", "Tap the link");
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function statusOf(result: Awaited<ReturnType<typeof action>>): number | null {
  if (result instanceof Response) return result.status;
  if (typeof result.init === "number") return result.init;
  return result.init?.status ?? null;
}

describe("creator-brief route action", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({});
    mocks.commitGenerationRequest.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
  });

  it("commits the structured brief with its ISO deadline and redirects", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });

    const result = await action(actionArgs(startForm({})));
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        "/creator-brief/55555555-5555-4555-8555-555555555555",
      );
    }
    expect(mocks.commitGenerationRequest).toHaveBeenCalledWith(
      {},
      actionAuth,
      expect.objectContaining({
        briefContext: expect.objectContaining({
          deliverableKind: "creator_brief",
          deadlineAt: "2026-09-20T09:00:00.000Z",
          talkingPoints: ["Open on the morning problem"],
        }),
      }),
      expect.any(Date),
    );
  });

  it("refuses a zone-less deadline instead of resolving it in the server's zone", async () => {
    const result = await action(
      actionArgs(startForm({ deadlineAt: "2026-09-20T09:00" })),
    );
    expect(statusOf(result)).toBe(400);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.issues?.join(" ")).toContain(
          "deadlineAt must include its time zone",
        );
      }
    }
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it("returns authored 400 feedback naming the failed field", async () => {
    const result = await action(
      actionArgs(startForm({ deadlineAt: "someday soon" })),
    );
    expect(statusOf(result)).toBe(400);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.error).toContain("creator brief request");
        expect(result.data.issues?.join(" ")).toContain("deadlineAt");
      }
    }
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });
});
