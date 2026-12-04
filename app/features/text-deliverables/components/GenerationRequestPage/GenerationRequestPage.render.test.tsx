// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CreatorBriefFields } from "~/features/creator-brief/components/CreatorBriefFields/CreatorBriefFields";
import { creatorBriefFieldLabels } from "~/features/creator-brief/components/CreatorBriefFields/CreatorBriefFields.fields";
import { fieldLabelsFrom } from "~/features/text-deliverables/request-issues";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";

import type {
  GenerationRequestBrief,
  GenerationRequestWorkspace,
} from "./GenerationRequestPage.types";

vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: vi.fn(),
}));

const { GenerationRequestPage } = await import("./GenerationRequestPage");

afterEach(() => cleanup());

const FORM_ID = "advertorial-request";

const workspace: GenerationRequestWorkspace = {
  canConfigureGeneration: false,
  products: [{ id: "product-1", name: "Neck Cream" }],
  audiences: [{ id: "audience-1", name: "Women 40+" }],
  funnels: [{ id: "funnel-1", name: "Shop", destination: "Storefront" }],
  library: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Benchmark.png",
      checksumSha256: null,
    },
  ],
  workflowInputs: [],
  recentWorkflows: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      deliverableKind: "advertorial",
      status: "running",
      failureCode: null,
      createdAt: new Date("2026-09-01T09:30:00.000Z"),
    },
  ],
  upload: {
    allowedContentTypes: ["image/png", "image/webp"],
    maximumSizeInBytes: 1024,
  },
};

function TestBriefFields(): React.ReactElement {
  return (
    <label>
      Angle
      <input name="angle" />
    </label>
  );
}

const testBrief: GenerationRequestBrief = {
  summary: "Give the angle.",
  labels: fieldLabelsFrom({ angle: "Angle" }),
  fields: <TestBriefFields />,
};

function renderPage(
  options: {
    readonly actionData?: TextDeliverableActionData;
    readonly brief?: GenerationRequestBrief;
    readonly workspaceOverride?: Partial<GenerationRequestWorkspace>;
  } = {},
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/advertorial",
      Component: () => (
        <GenerationRequestPage
          formId={FORM_ID}
          deliverable={{
            label: "Advertorial",
            lowerLabel: "advertorial",
            withArticle: "an advertorial",
            description: "Write an advertorial.",
          }}
          workspace={{ ...workspace, ...options.workspaceOverride }}
          brief={options.brief ?? testBrief}
          sources={{
            guidance: "Add benchmark advertorials.",
            defaultPurpose: "benchmark_reference",
          }}
          runPathFor={(workflowId) => `/advertorial/${workflowId}`}
          actionData={options.actionData}
        />
      ),
      action: () => null,
    },
  ]);
  return render(<Stub initialEntries={["/advertorial"]} />);
}

function requestForm(): HTMLFormElement {
  const form = document.getElementById(FORM_ID);
  if (!(form instanceof HTMLFormElement)) {
    throw new Error("expected the request form");
  }
  return form;
}

function precedes(first: Element, second: Element): boolean {
  return (
    (first.compareDocumentPosition(second) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
    0
  );
}

describe("generation request page", () => {
  it("presents the four steps in order, with sources optional and the primary action last", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Advertorial" });

    const nav = screen.getByRole("navigation", { name: "Request steps" });
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual([
      "1.Campaign context",
      "2.Creative brief",
      "3.Sources(optional)",
      "4.Review and generate",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      `#${FORM_ID}-step-context`,
      `#${FORM_ID}-step-brief`,
      `#${FORM_ID}-step-sources`,
      `#${FORM_ID}-step-review`,
    ]);

    const stepHeadings = ["context", "brief", "sources", "review"].map(
      (key) =>
        document.getElementById(`${FORM_ID}-step-${key}-heading`)?.textContent,
    );
    expect(stepHeadings).toEqual([
      "Campaign context",
      "Creative brief",
      "Sources",
      "Review and generate",
    ]);
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Recent advertorial runs",
      }),
    ).not.toBeNull();

    const context = document.getElementById(`${FORM_ID}-step-context`);
    const brief = document.getElementById(`${FORM_ID}-step-brief`);
    const sources = document.getElementById(`${FORM_ID}-step-sources`);
    const generate = screen.getByRole("button", {
      name: "Generate advertorial",
    });
    if (context === null || brief === null || sources === null) {
      throw new Error("expected every step section");
    }
    expect(precedes(context, brief)).toBe(true);
    expect(precedes(brief, sources)).toBe(true);
    expect(precedes(sources, generate)).toBe(true);
    // Every step is a focus target for the navigation and feedback.
    for (const step of [context, brief, sources]) {
      expect(step.getAttribute("tabindex")).toBe("-1");
    }
  });

  it("keeps the source picker and the primary action outside the request form yet bound to it", async () => {
    const { container } = renderPage();
    await screen.findByRole("heading", { name: "Advertorial" });

    const form = requestForm();
    const generate = screen.getByRole("button", {
      name: "Generate advertorial",
    });
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the primary action");
    }
    expect(generate.form).toBe(form);
    expect(generate.closest("form")).toBeNull();
    expect(generate.disabled).toBe(false);

    expect(form.contains(screen.getByLabelText("Product"))).toBe(true);
    expect(form.contains(screen.getByLabelText("Angle"))).toBe(true);
    expect(container.querySelector("form form")).toBeNull();
    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(sourcesInput.form).toBe(form);
    expect(form.contains(sourcesInput)).toBe(false);
    expect(
      screen.getByLabelText("Search the Library").closest("form"),
    ).not.toBe(form);
    // The complete request is what the form submits: intent, governed
    // references, brief, and the sibling picker's selection.
    const submission = new FormData(form);
    expect(Array.from(submission.keys())).toEqual([
      "intent",
      "productId",
      "audienceId",
      "funnelId",
      "angle",
      "sources",
    ]);
  });

  it("keeps entered values and source selections while working across steps", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Advertorial" });

    const angle = screen.getByLabelText("Angle");
    fireEvent.change(angle, { target: { value: "The barrier story" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Benchmark.png" }));
    fireEvent.change(
      screen.getByLabelText("Pasted reference text (optional)"),
      { target: { value: "Survey notes" } },
    );
    fireEvent.click(screen.getByRole("link", { name: "1.Campaign context" }));

    if (!(angle instanceof HTMLInputElement)) {
      throw new Error("expected the angle input");
    }
    expect(angle.value).toBe("The barrier story");
    expect(
      screen.getByRole("button", { name: "Remove Benchmark.png" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove Pasted text" }),
    ).not.toBeNull();
    const sources = new FormData(requestForm()).get("sources");
    if (typeof sources !== "string") {
      throw new Error("expected the submitted sources field");
    }
    expect(JSON.parse(sources)).toHaveLength(2);
  });

  it("returns a refused start to the first affected field and repeats each issue in its step", async () => {
    renderPage({
      actionData: {
        success: false,
        intent: "start",
        error: "The advertorial request was not committed.",
        issues: ["angle: Too big", "sources must be valid JSON"],
      },
    });
    await screen.findByRole("heading", { name: "Advertorial" });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "The advertorial request was not committed.",
    );
    expect(alert.textContent).toContain("Angle: Too big");
    expect(alert.textContent).toContain("Sources: must be valid JSON");
    expect(alert.textContent).not.toContain("angle:");
    const review = document.getElementById(`${FORM_ID}-step-review`);
    expect(review?.contains(alert)).toBe(true);

    const brief = document.getElementById(`${FORM_ID}-step-brief`);
    const sources = document.getElementById(`${FORM_ID}-step-sources`);
    const context = document.getElementById(`${FORM_ID}-step-context`);
    expect(brief?.textContent).toContain("Needs attention");
    expect(brief?.textContent).toContain("Angle: Too big");
    expect(brief?.textContent).not.toContain("Sources:");
    expect(sources?.textContent).toContain("Sources: must be valid JSON");
    expect(context?.textContent).not.toContain("Needs attention");

    expect(document.activeElement).toBe(screen.getByLabelText("Angle"));

    // A hidden field has no control to land on, so its step receives focus.
    fireEvent.click(screen.getByRole("button", { name: "Go to sources" }));
    expect(document.activeElement).toBe(sources);
    fireEvent.click(
      screen.getByRole("button", { name: "Go to creative brief" }),
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Angle"));
  });

  it("focuses the alert itself when the refusal names no field", async () => {
    renderPage({
      actionData: {
        success: false,
        intent: "start",
        error: "The daily generation limit is reached.",
      },
    });
    await screen.findByRole("heading", { name: "Advertorial" });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("The daily generation limit is reached.");
    expect(document.activeElement).toBe(alert);
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Go to/u })).toBeNull();
  });

  it("returns a stale governed selection to the campaign context field", async () => {
    renderPage({
      actionData: {
        success: false,
        intent: "start",
        error: "The advertorial request was not committed.",
        issues: ["productId: must still be active"],
      },
    });
    await screen.findByRole("heading", { name: "Advertorial" });

    const product = screen.getByLabelText("Product");
    expect(screen.getByRole("alert").textContent).toContain(
      "Product: must still be active",
    );
    expect(document.activeElement).toBe(product);
    const context = document.getElementById(`${FORM_ID}-step-context`);
    expect(context?.textContent).toContain("Needs attention");
  });

  it("lands on the visible stand-in for a hidden brief field", async () => {
    renderPage({
      brief: {
        summary: "Give the brief.",
        labels: creatorBriefFieldLabels,
        fields: <CreatorBriefFields />,
      },
      actionData: {
        success: false,
        intent: "start",
        error: "The creator brief request was not committed.",
        issues: ["deadlineAt must include its time zone"],
      },
    });
    await screen.findByRole("heading", { name: "Advertorial" });

    expect(screen.getByRole("alert").textContent).toContain(
      "Deadline: must include its time zone",
    );
    const deadline = screen.getByLabelText("Deadline");
    expect(document.activeElement).toBe(deadline);
    expect(deadline.getAttribute("type")).toBe("datetime-local");
  });

  it("ignores search answers and shows nothing when the start was not refused", async () => {
    renderPage({
      actionData: { success: true, intent: "search", results: [] },
    });
    await screen.findByRole("heading", { name: "Advertorial" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables the primary action as guidance while governed setup is incomplete", async () => {
    renderPage({ workspaceOverride: { funnels: [] } });
    await screen.findByRole("heading", { name: "Advertorial" });

    const generate = screen.getByRole("button", {
      name: "Generate advertorial",
    });
    if (!(generate instanceof HTMLButtonElement)) {
      throw new Error("expected the primary action");
    }
    expect(generate.disabled).toBe(true);
    expect(generate.getAttribute("aria-describedby")).toBe(
      "generation-readiness",
    );
    expect(
      screen.getByText(
        "Generation is unavailable until the setup noted above is complete.",
      ),
    ).not.toBeNull();
    const readiness = screen.getByRole("status", {
      name: "Generation setup required",
    });
    expect(precedes(readiness, requestForm())).toBe(true);
  });

  it("lists this deliverable's recent runs beside the sequence in human words", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Advertorial" });

    const aside = screen.getByRole("complementary", {
      name: "Recent advertorial runs",
    });
    const run = screen.getByRole("link", { name: /Run 11111111/u });
    expect(aside.contains(run)).toBe(true);
    expect(run.getAttribute("href")).toBe(
      "/advertorial/11111111-1111-4111-8111-111111111111",
    );
    expect(run.textContent).toContain("Running");
    expect(run.textContent).toContain("Started 1 Sep 2026, 09:30 UTC");
    expect(
      screen
        .getByRole("link", { name: "Open the Workflow Center" })
        .getAttribute("href"),
    ).toBe("/workflows");
  });
});
