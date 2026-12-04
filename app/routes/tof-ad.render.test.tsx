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
  default: TofAdWorkspace,
  action,
  headers,
  loader,
  meta,
} = await import("./tof-ad");
type LoaderData = Awaited<ReturnType<typeof loader>>;

afterEach(() => cleanup());

const loaderData: LoaderData = {
  canConfigureGeneration: false,
  kind: "tof_ad",
  quantityCeiling: 10,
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
      deliverableKind: "tof_ad",
      status: "completed",
      failureCode: null,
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
  stubAction: () => unknown = () => null,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/tof-ad",
      Component: TofAdWorkspace,
      loader: () => data,
      action: stubAction,
    },
  ]);
  return render(<Stub initialEntries={["/tof-ad"]} />);
}

describe("top-of-funnel ad workspace page", () => {
  it("renders the structured §7.2 brief fields, bounded quantity, placements, and source pickers", async () => {
    renderWorkspace();

    expect(
      await screen.findByRole("heading", { name: "Top-of-funnel ad" }),
    ).not.toBeNull();
    for (const label of [
      "Output mode",
      "Quantity",
      "Placement 1 name",
      "Placement 1 width",
      "Placement 1 height",
      "Placement 1 aspect ratio",
      "Visual style direction (optional)",
      "Layout direction (optional)",
      "Offer (optional)",
      "Call to action",
      "Required badges (one per line)",
      "Required claims (one per line)",
      "Prohibited claims (one per line)",
      "Text overlay requirements (optional)",
      "Product",
      "Audience",
      "Funnel",
      "Search the Library",
      "Pasted reference text (optional)",
    ]) {
      expect(screen.getByLabelText(label)).not.toBeNull();
    }
    const quantity = screen.getByLabelText("Quantity");
    expect(quantity.getAttribute("max")).toBe("10");
    expect(quantity.getAttribute("min")).toBe("1");
    const quantityHint = screen.getByText("Up to 10 items per run.");
    expect(quantity.getAttribute("aria-describedby")).toBe(quantityHint.id);
    for (const mode of ["Copy only", "Images only", "Images and copy"]) {
      expect(screen.getByRole("option", { name: mode })).not.toBeNull();
    }
    expect(screen.getByText("Approved product shot.png")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Add temporary.png" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Generate top-of-funnel ad" }),
    ).not.toBeNull();
    const generate = screen.getByRole("button", {
      name: "Generate top-of-funnel ad",
    });
    expect(generate).toBeInstanceOf(HTMLButtonElement);
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the top-of-funnel generation button");
    }
    expect(generate.disabled).toBe(false);
  });

  it.each(missingWorkspaceCases)(
    "explains a missing $kind and prevents a futile request",
    async ({ kind, data }) => {
      renderWorkspace(data);
      await screen.findByRole("heading", { name: "Top-of-funnel ad" });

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
        name: "Generate top-of-funnel ad",
      });
      expect(generate).toBeInstanceOf(HTMLButtonElement);
      if (!(generate instanceof HTMLButtonElement)) {
        throw new Error("expected the top-of-funnel generation button");
      }
      expect(generate.disabled).toBe(true);
    },
  );

  it("links an administrator directly to generation configuration when setup is incomplete", async () => {
    renderWorkspace({
      ...loaderData,
      funnels: [],
      canConfigureGeneration: true,
    });
    await screen.findByRole("heading", { name: "Top-of-funnel ad" });

    expect(
      screen
        .getByRole("link", { name: "Open generation configuration" })
        .getAttribute("href"),
    ).toBe("/generation/configuration");
    expect(screen.queryByText(/Ask an administrator/u)).toBeNull();
  });

  it("keeps the source picker's search form outside the request form and the placements inside it", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Top-of-funnel ad" });

    expect(container.querySelector("form form")).toBeNull();
    const commitButton = screen.getByRole("button", {
      name: "Generate top-of-funnel ad",
    });
    if (!(commitButton instanceof HTMLButtonElement)) {
      throw new Error("expected the top-of-funnel generation button");
    }
    // The primary action closes the sequence after the sibling source picker,
    // so it sits outside the form and names it through the form attribute.
    const requestForm = commitButton.form;
    if (requestForm === null) throw new Error("expected the request form");
    expect(requestForm.id).toBe("tof_ad-request");
    expect(commitButton.closest("form")).toBeNull();
    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(sourcesInput.form).toBe(requestForm);
    const placementsInput = container.querySelector('input[name="placements"]');
    if (!(placementsInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden placements input");
    }
    expect(placementsInput.form).toBe(requestForm);
    expect(
      screen.getByLabelText("Search the Library").closest("form"),
    ).not.toBe(requestForm);
  });

  it("defaults a Library selection to the product-visual purpose", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Top-of-funnel ad" });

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

  it("builds the placements submission from its rows", async () => {
    const { container } = renderWorkspace();
    await screen.findByRole("heading", { name: "Top-of-funnel ad" });

    fireEvent.change(screen.getByLabelText("Placement 1 name"), {
      target: { value: "Meta feed" },
    });
    fireEvent.change(screen.getByLabelText("Placement 1 aspect ratio"), {
      target: { value: "4:5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add placement" }));
    fireEvent.change(screen.getByLabelText("Placement 2 name"), {
      target: { value: "Story" },
    });
    fireEvent.change(screen.getByLabelText("Placement 2 width"), {
      target: { value: "1080" },
    });
    fireEvent.change(screen.getByLabelText("Placement 2 height"), {
      target: { value: "1920" },
    });
    const placementsInput = container.querySelector('input[name="placements"]');
    if (!(placementsInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden placements input");
    }
    expect(JSON.parse(placementsInput.value)).toEqual([
      { name: "Meta feed", aspectRatio: "4:5" },
      { name: "Story", pixelWidth: 1080, pixelHeight: 1920 },
    ]);
  });

  it("lists the deliverable's recent runs with durable status", async () => {
    renderWorkspace();
    await screen.findByRole("heading", {
      name: "Recent top-of-funnel ad runs",
    });
    const link = screen.getByRole("link", { name: /Run 11111111/u });
    expect(link.getAttribute("href")).toBe(
      "/tof-ad/11111111-1111-4111-8111-111111111111",
    );
    expect(link.textContent).toContain("Completed");
    expect(link.textContent).not.toContain("completed");
  });

  it("renders authored commit feedback with its bounded field issues", async () => {
    renderWorkspace(loaderData, () => ({
      success: false,
      intent: "start",
      error: "The top-of-funnel ad request was not committed.",
      issues: [
        "placements.0.pixelHeight: must supply pixel dimensions as a pair",
      ],
    }));
    await screen.findByRole("heading", { name: "Top-of-funnel ad" });

    fireEvent.change(screen.getByLabelText("Call to action"), {
      target: { value: "Shop now" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Generate top-of-funnel ad" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "The top-of-funnel ad request was not committed.",
    );
    // A placement issue names the exact row input a person sees and lands
    // focus on it, even though placements submit as one hidden JSON field.
    expect(alert.textContent).toContain(
      "Placement 1 height: must supply pixel dimensions as a pair",
    );
    expect(alert.textContent).not.toContain("placements.0");
    expect(document.activeElement).toBe(
      screen.getByLabelText("Placement 1 height"),
    );
    const briefStep = document.getElementById("tof_ad-request-step-brief");
    expect(briefStep?.textContent).toContain("Needs attention");
  });

  it("titles the page and never permits shared caching", () => {
    expect(meta()).toEqual([
      { title: "Top-of-funnel ad · Beauty Co. Creative Workspace" },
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
  const url = new URL("https://example.test/tof-ad");
  return {
    request: new Request(url, { method: "POST", body: form }),
    params: {},
    url,
    pattern: "/tof-ad",
    context: new RouterContextProvider(),
  };
}

function loaderArgs(): Parameters<typeof loader>[0] {
  const url = new URL("https://example.test/tof-ad");
  return {
    request: new Request(url),
    params: {},
    url,
    pattern: "/tof-ad",
    context: new RouterContextProvider(),
  };
}

const placements = JSON.stringify([
  {
    name: "Meta feed",
    pixelWidth: 1080,
    pixelHeight: 1350,
    aspectRatio: "4:5",
  },
  { name: "Story", aspectRatio: "9:16" },
]);

function startForm(entries: Record<string, string>): FormData {
  const form = new FormData();
  form.set("intent", "start");
  form.set("productId", "11111111-1111-4111-8111-111111111111");
  form.set("audienceId", "22222222-2222-4222-8222-222222222222");
  form.set("funnelId", "33333333-3333-4333-8333-333333333333");
  form.set("sources", "[]");
  form.set("outputMode", "image_and_copy");
  form.set("quantity", "2");
  form.set("placements", placements);
  form.set("callToAction", "Shop now");
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  return form;
}

function statusOf(result: Awaited<ReturnType<typeof action>>): number | null {
  if (result instanceof Response) return result.status;
  if (typeof result.init === "number") return result.init;
  return result.init?.status ?? null;
}

describe("top-of-funnel ad route action", () => {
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

  it("commits the structured placement-aware brief and redirects to the new run", async () => {
    mocks.commitGenerationRequest.mockResolvedValue({
      workflowId: "55555555-5555-4555-8555-555555555555",
      launchOutboxEventId: "66666666-6666-4666-8666-666666666666",
    });

    const result = await action(
      actionArgs(
        startForm({
          requiredBadges: "Dermatologist reviewed",
          prohibitedClaims: "Cures eczema",
          textOverlayRequirements: "Badge top-left",
        }),
      ),
    );

    expect(result instanceof Response).toBe(true);
    if (result instanceof Response) {
      expect(result.status).toBe(303);
      expect(result.headers.get("Location")).toBe(
        "/tof-ad/55555555-5555-4555-8555-555555555555",
      );
    }
    expect(mocks.commitGenerationRequest).toHaveBeenCalledWith(
      {},
      actionAuth,
      expect.objectContaining({
        briefContext: {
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
          callToAction: "Shop now",
          requiredBadges: ["Dermatologist reviewed"],
          requiredClaims: [],
          prohibitedClaims: ["Cures eczema"],
          textOverlayRequirements: "Badge top-left",
        },
        sources: [],
      }),
      expect.any(Date),
    );
    expect(mocks.dispatchImmediateGenerationLaunch).toHaveBeenCalledTimes(1);
  });

  it("returns authored 400 feedback naming an invalid placement", async () => {
    const result = await action(
      actionArgs(
        startForm({
          placements: JSON.stringify([{ name: "Feed", pixelWidth: 1080 }]),
        }),
      ),
    );

    expect(statusOf(result)).toBe(400);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.error).toContain("top-of-funnel ad request");
        expect(result.data.issues?.[0]).toMatch(/placements\.0\.pixelHeight/u);
      }
    }
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it("returns authored 400 feedback for a missing quantity or malformed JSON", async () => {
    const missingQuantity = startForm({});
    missingQuantity.delete("quantity");
    expect(statusOf(await action(actionArgs(missingQuantity)))).toBe(400);
    expect(
      statusOf(await action(actionArgs(startForm({ placements: "{" })))),
    ).toBe(400);
    expect(
      statusOf(await action(actionArgs(startForm({ sources: "{" })))),
    ).toBe(400);
    expect(mocks.commitGenerationRequest).not.toHaveBeenCalled();
  });

  it("surfaces a quantity the active policy refuses as authored 409 feedback", async () => {
    mocks.commitGenerationRequest.mockRejectedValue(
      new GenerationRequestFormRefusal(
        "The requested quantity exceeds the active policy.",
        {
          status: 409,
          issues: ["quantity: exceeds the active policy"],
        },
      ),
    );

    const result = await action(actionArgs(startForm({ quantity: "11" })));
    expect(statusOf(result)).toBe(409);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.intent).toBe("start");
        expect(result.data.error).toBe(
          "The top-of-funnel ad request was not committed. Check the affected fields and try again.",
        );
        expect(result.data.issues).toEqual([
          "quantity: exceeds the active policy",
        ]);
      }
    }
    expect(mocks.dispatchImmediateGenerationLaunch).not.toHaveBeenCalled();
  });

  it("surfaces a reached budget as authored 429 feedback", async () => {
    mocks.commitGenerationRequest.mockRejectedValue(
      new GenerationRequestFormRefusal(
        "The daily generation limit is reached.",
        { status: 429 },
      ),
    );
    const result = await action(actionArgs(startForm({})));
    expect(statusOf(result)).toBe(429);
    if (!(result instanceof Response)) {
      expect(result.data.success).toBe(false);
      if (!result.data.success) {
        expect(result.data.error).toBe(
          "The daily generation limit is reached.",
        );
      }
    }
  });

  it("rethrows an authorization Response from the commit boundary", async () => {
    mocks.commitGenerationRequest.mockRejectedValue(
      new Response("Creator access is required to start generation.", {
        status: 403,
      }),
    );
    await expect(action(actionArgs(startForm({})))).rejects.toMatchObject({
      status: 403,
    });
  });

  it("answers a search intent from the authorized retrieval boundary", async () => {
    mocks.searchGenerationLibrary.mockResolvedValue([
      { assetId: "a1", name: "Approved product shot.png", score: 0.92 },
    ]);
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "product hero shot");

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
    form.set("query", "product hero shot");

    const result = await action(actionArgs(form));
    expect(statusOf(result)).toBe(503);
  });

  it("rethrows a conflict Response from the search boundary instead of relabelling it", async () => {
    mocks.searchGenerationLibrary.mockRejectedValue(
      new Response("Retrieval is not configured.", { status: 409 }),
    );
    const form = new FormData();
    form.set("intent", "search");
    form.set("query", "product hero shot");

    await expect(action(actionArgs(form))).rejects.toMatchObject({
      status: 409,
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

  it("lets a real failure surface instead of masking it as feedback", async () => {
    mocks.commitGenerationRequest.mockRejectedValue(new Error("database down"));
    await expect(action(actionArgs(startForm({})))).rejects.toThrow(
      "database down",
    );
  });
});

describe("top-of-funnel ad route loader", () => {
  function policyDatabase(configs: readonly unknown[]): unknown {
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve(configs.map((config) => ({ config }))),
          }),
        }),
      }),
    };
  }

  beforeEach(() => {
    mocks.requireAccessAuth.mockReset().mockReturnValue(actionAuth);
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
          deliverableKind: "bof_ad",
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

  it("filters the shared workspace read to this deliverable's runs and reads the policy ceiling", async () => {
    mocks.getDatabase.mockReset().mockReturnValue(
      policyDatabase([
        {
          attemptBudget: 2,
          novelty: {
            embeddingSpace: {
              model: "embedding-test",
              dimensions: 2,
              distanceFunction: "cosine",
              fingerprintSchemaVersion: "v1",
            },
            semanticDistanceThreshold: 0.2,
            comparisonFeatures: [],
          },
          quality: { minimumQualityScore: 0.7 },
          retention: {
            outputRetentionDays: 30,
            fingerprintRetentionDays: 180,
            exactCopyProtectionDays: 365,
          },
          budgets: { perUserConcurrentWorkflows: 2, perUserDailyWorkflows: 20 },
          quantity: { maximumItemsPerRequest: 6 },
        },
      ]),
    );

    const data = await loader(loaderArgs());
    expect(data.kind).toBe("tof_ad");
    expect(data.recentWorkflows).toHaveLength(1);
    expect(data.recentWorkflows[0]?.deliverableKind).toBe("tof_ad");
    expect(data.quantityCeiling).toBe(6);
    expect(data.upload.maximumSizeInBytes).toBe(1024);
  });

  it("shows the capability ceiling when no single active policy exists", async () => {
    mocks.getDatabase.mockReset().mockReturnValue(policyDatabase([]));
    const data = await loader(loaderArgs());
    expect(data.quantityCeiling).toBe(40);
  });
});
