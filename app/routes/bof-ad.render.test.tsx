// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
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
  default: BofAdWorkspace,
  action,
  headers,
  loader,
  meta,
} = await import("./bof-ad");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => cleanup());

const loaderData: LoaderData = {
  canConfigureGeneration: false,
  kind: "bof_ad",
  quantityCeiling: 4,
  products: [{ id: "product-1", name: "Neck Cream" }],
  audiences: [{ id: "audience-1", name: "Returning visitors" }],
  funnels: [{ id: "funnel-1", name: "Checkout", destination: "Cart" }],
  library: [],
  workflowInputs: [],
  recentWorkflows: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      deliverableKind: "bof_ad",
      status: "failed",
      failureCode: "no_acceptable_candidate",
      createdAt: new Date("2026-09-01T12:00:00.000Z"),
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
      path: "/bof-ad",
      Component: BofAdWorkspace,
      loader: () => data,
      action: () => null,
    },
  ]);
  return render(<Stub initialEntries={["/bof-ad"]} />);
}

describe("bottom-of-funnel ad workspace page", () => {
  it("presents the conversion-stage deliverable with its own bounded form and run links", async () => {
    renderWorkspace();

    expect(
      await screen.findByRole("heading", { name: "Bottom-of-funnel ad" }),
    ).not.toBeNull();
    expect(screen.getByText(/conversion-stage ad/u)).not.toBeNull();
    expect(screen.getByLabelText("Quantity").getAttribute("max")).toBe("4");
    expect(screen.getByText("Up to 4 items per run.")).not.toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Generate bottom-of-funnel ad",
      }),
    ).not.toBeNull();
    const generate = screen.getByRole("button", {
      name: "Generate bottom-of-funnel ad",
    });
    expect(generate).toBeInstanceOf(HTMLButtonElement);
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the bottom-of-funnel generation button");
    }
    expect(generate.disabled).toBe(false);
    expect(
      screen.getByRole("heading", { name: "Recent bottom-of-funnel ad runs" }),
    ).not.toBeNull();
    const link = screen.getByRole("link", { name: /Run 11111111/u });
    expect(link.getAttribute("href")).toBe(
      "/bof-ad/11111111-1111-4111-8111-111111111111",
    );
    expect(link.textContent).toContain("Failed");
    expect(link.textContent).not.toContain("failed");
  });

  it.each(missingWorkspaceCases)(
    "explains a missing $kind and prevents a futile request",
    async ({ kind, data }) => {
      renderWorkspace(data);
      await screen.findByRole("heading", { name: "Bottom-of-funnel ad" });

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
        name: "Generate bottom-of-funnel ad",
      });
      expect(generate).toBeInstanceOf(HTMLButtonElement);
      if (!(generate instanceof HTMLButtonElement)) {
        throw new Error("expected the bottom-of-funnel generation button");
      }
      expect(generate.disabled).toBe(true);
    },
  );

  it("links an administrator directly to generation configuration when setup is incomplete", async () => {
    renderWorkspace({
      ...loaderData,
      products: [],
      canConfigureGeneration: true,
    });
    await screen.findByRole("heading", { name: "Bottom-of-funnel ad" });

    expect(
      screen
        .getByRole("link", { name: "Open generation configuration" })
        .getAttribute("href"),
    ).toBe("/generation/configuration");
    expect(screen.queryByText(/Ask an administrator/u)).toBeNull();
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Bottom-of-funnel ad · Beauty Co. Creative Workspace" },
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

function routeArgs(
  request: Request,
): Parameters<typeof action>[0] & Parameters<typeof loader>[0] {
  const url = new URL("https://example.test/bof-ad");
  return {
    request,
    params: {},
    url,
    pattern: "/bof-ad",
    context: new RouterContextProvider(),
  };
}

describe("bottom-of-funnel ad route action and loader", () => {
  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
    mocks.getDatabase.mockReset().mockReturnValue({
      select: () => ({
        from: () => ({
          where: () => ({ limit: () => Promise.resolve([]) }),
        }),
      }),
    });
    mocks.commitGenerationRequest.mockReset();
    mocks.dispatchImmediateGenerationLaunch.mockReset().mockResolvedValue({
      claimed: 1,
      dispatched: 1,
      retried: 0,
      exhausted: 0,
    });
    mocks.waitUntil.mockReset();
    mocks.loadGenerationWorkspace.mockReset().mockResolvedValue({
      canConfigureGeneration: false,
      products: loaderData.products,
      audiences: loaderData.audiences,
      funnels: loaderData.funnels,
      library: [],
      workflowInputs: [],
      recentWorkflows: [
        ...loaderData.recentWorkflows,
        {
          id: "99999999-9999-4999-8999-999999999999",
          deliverableKind: "tof_ad",
          status: "running",
          failureCode: null,
          createdAt: new Date("2026-09-01T13:00:00.000Z"),
        },
      ],
    });
    mocks.getStoragePolicy.mockReset().mockReturnValue({
      allowedContentTypes: ["image/png", "image/webp"],
      maximumUploadSizeInBytes: 1024,
    });
  });

  it("commits a bottom-of-funnel brief and redirects under its own path", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });
    const form = new FormData();
    form.set("intent", "start");
    form.set("productId", "11111111-1111-4111-8111-111111111111");
    form.set("audienceId", "22222222-2222-4222-8222-222222222222");
    form.set("funnelId", "33333333-3333-4333-8333-333333333333");
    form.set("sources", "[]");
    form.set("outputMode", "copy_only");
    form.set("quantity", "1");
    form.set(
      "placements",
      JSON.stringify([{ name: "Square", aspectRatio: "1:1" }]),
    );
    form.set("offer", "Bundle and save 25%");
    form.set("callToAction", "Buy the bundle");

    const result = await action(
      routeArgs(
        new Request("https://example.test/bof-ad", {
          method: "POST",
          body: form,
        }),
      ),
    );
    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        "/bof-ad/55555555-5555-4555-8555-555555555555",
      );
    }
    expect(mocks.commitGenerationRequest).toHaveBeenCalledWith(
      expect.anything(),
      actionAuth,
      expect.objectContaining({
        briefContext: expect.objectContaining({
          deliverableKind: "bof_ad",
          outputMode: "copy_only",
          offer: "Bundle and save 25%",
          callToAction: "Buy the bundle",
        }),
      }),
      expect.any(Date),
    );
  });

  it("filters the shared workspace read to bottom-of-funnel runs", async () => {
    const data = await loader(
      routeArgs(new Request("https://example.test/bof-ad")),
    );
    expect(data.kind).toBe("bof_ad");
    expect(data.recentWorkflows.map((row) => row.deliverableKind)).toEqual([
      "bof_ad",
    ]);
    expect(data.quantityCeiling).toBe(40);
  });
});
