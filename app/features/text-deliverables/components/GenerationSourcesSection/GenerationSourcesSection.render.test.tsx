// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

function submittedSourcesOf(container: HTMLElement): unknown {
  const sourcesInput = container.querySelector('input[name="sources"]');
  if (!(sourcesInput instanceof HTMLInputElement)) {
    throw new Error("expected the hidden sources input");
  }
  return JSON.parse(sourcesInput.value);
}

vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: vi.fn(),
}));

const { GenerationSourcesSection } = await import("./GenerationSourcesSection");

afterEach(() => cleanup());

const upload = {
  allowedContentTypes: ["image/png" as const, "image/webp" as const],
  maximumSizeInBytes: 1024,
};

function renderSection(
  action: () => unknown = () => null,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/advertorial",
      Component: () => (
        <>
          <GenerationSourcesSection
            formId="request-form"
            library={[
              {
                id: "22222222-2222-4222-8222-222222222222",
                name: "Benchmark.png",
              },
            ]}
            workflowInputs={[
              {
                id: "33333333-3333-4333-8333-333333333333",
                name: "upload.png",
                processingStatus: "processing",
              },
              {
                id: "55555555-5555-4555-8555-555555555555",
                name: "ready.png",
                processingStatus: "ready",
              },
            ]}
            upload={upload}
            defaultPurpose="benchmark_reference"
          />
          <form id="request-form" />
        </>
      ),
      action,
    },
  ]);
  return render(<Stub initialEntries={["/advertorial"]} />);
}

describe("generation sources section", () => {
  it("submits through the sibling request form without nesting its search form", async () => {
    const { container } = renderSection();
    await screen.findByLabelText("Search the Library");

    const sourcesInput = container.querySelector('input[name="sources"]');
    if (!(sourcesInput instanceof HTMLInputElement)) {
      throw new Error("expected the hidden sources input");
    }
    expect(sourcesInput.form?.id).toBe("request-form");
    expect(sourcesInput.closest("form")).toBeNull();
    expect(container.querySelector("form form")).toBeNull();
    expect(
      screen.getByLabelText("Search the Library").closest("form")?.id,
    ).not.toBe("request-form");
  });

  it("starts with nothing selected and says what that means", async () => {
    renderSection();
    await screen.findByLabelText("Search the Library");
    expect(screen.getByText(/Nothing selected yet/u)).not.toBeNull();
    expect(screen.getByText("0 of up to 20")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Selected sources" })).toBeNull();
  });

  it("offers every purpose by its human label while submitting the schema value", async () => {
    const { container } = renderSection();
    await screen.findByLabelText("Search the Library");

    const purpose = screen.getByLabelText("Purpose for Benchmark.png");
    if (!(purpose instanceof HTMLSelectElement)) {
      throw new Error("expected the purpose select");
    }
    expect(
      Array.from(purpose.options).map((option) => [
        option.value,
        option.textContent,
      ]),
    ).toEqual([
      ["benchmark_reference", "Benchmark reference"],
      ["product_visual", "Product visual"],
      ["brand_asset", "Brand asset"],
      ["supporting_material", "Supporting material"],
    ]);
    expect(purpose.value).toBe("benchmark_reference");

    fireEvent.change(purpose, { target: { value: "brand_asset" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Benchmark.png" }));

    expect(submittedSourcesOf(container)).toEqual([
      {
        kind: "library_reference",
        assetId: "22222222-2222-4222-8222-222222222222",
        purpose: "brand_asset",
        selectionMethod: "exact",
      },
    ]);
    const selected = screen.getByRole("list", { name: "Selected sources" });
    expect(within(selected).getByText("Benchmark.png")).not.toBeNull();
    expect(
      within(selected).getByText("Library reference · Brand asset"),
    ).not.toBeNull();
    expect(screen.getByText("1 of up to 20")).not.toBeNull();
    expect(screen.queryByText(/brand_asset/u)).toBeNull();
  });

  it("carries pasted text into the submission with its chosen purpose and lets it be removed", async () => {
    const { container } = renderSection();
    await screen.findByLabelText("Search the Library");

    fireEvent.change(
      screen.getByLabelText("Pasted reference text (optional)"),
      { target: { value: "  Competitor angle notes.  " } },
    );
    fireEvent.change(screen.getByLabelText("Pasted text purpose"), {
      target: { value: "brand_asset" },
    });

    expect(submittedSourcesOf(container)).toEqual([
      {
        kind: "pasted_text",
        text: "Competitor angle notes.",
        purpose: "brand_asset",
      },
    ]);
    const selected = screen.getByRole("list", { name: "Selected sources" });
    expect(within(selected).getByText("Pasted text")).not.toBeNull();
    expect(within(selected).getByText("Brand asset")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove Pasted text" }));
    expect(submittedSourcesOf(container)).toEqual([]);
    const paste = screen.getByLabelText("Pasted reference text (optional)");
    if (!(paste instanceof HTMLTextAreaElement)) {
      throw new Error("expected the pasted text field");
    }
    expect(paste.value).toBe("");
  });

  it("names a temporary upload's state in Library words and disables it until it is ready", async () => {
    renderSection();
    await screen.findByLabelText("Search the Library");

    const uploads = screen.getByRole("list", { name: "Temporary uploads" });
    expect(within(uploads).getByText("Processing")).not.toBeNull();
    expect(within(uploads).getByText("Ready")).not.toBeNull();
    expect(screen.queryByText("upload.png · processing")).toBeNull();
    const addProcessing = screen.getByRole("button", {
      name: "Add upload.png",
    });
    if (!(addProcessing instanceof HTMLButtonElement)) {
      throw new Error("expected the upload row's add button");
    }
    expect(addProcessing.disabled).toBe(true);
    const addReady = screen.getByRole("button", { name: "Add ready.png" });
    if (!(addReady instanceof HTMLButtonElement)) {
      throw new Error("expected the ready row's add button");
    }
    expect(addReady.disabled).toBe(false);
  });

  it("adds each exact asset once, across Library and ready uploads, and removes by name", async () => {
    const { container } = renderSection();
    await screen.findByLabelText("Search the Library");

    const addLibrary = screen.getByRole("button", {
      name: "Add Benchmark.png",
    });
    fireEvent.click(addLibrary);
    fireEvent.click(addLibrary);
    fireEvent.click(screen.getByRole("button", { name: "Add ready.png" }));

    expect(submittedSourcesOf(container)).toEqual([
      {
        kind: "library_reference",
        assetId: "22222222-2222-4222-8222-222222222222",
        purpose: "benchmark_reference",
        selectionMethod: "exact",
      },
      {
        kind: "workflow_input",
        assetId: "55555555-5555-4555-8555-555555555555",
        purpose: "benchmark_reference",
      },
    ]);
    expect(screen.getByText("2 of up to 20")).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Benchmark.png" }),
    );
    expect(submittedSourcesOf(container)).toEqual([
      {
        kind: "workflow_input",
        assetId: "55555555-5555-4555-8555-555555555555",
        purpose: "benchmark_reference",
      },
    ]);
  });

  it("adds a search result with semantic_search provenance and a match percentage", async () => {
    const { container } = renderSection(() => ({
      success: true,
      intent: "search",
      results: [
        {
          assetId: "44444444-4444-4444-8444-444444444444",
          name: "Discovered.png",
          score: 0.91,
        },
      ],
    }));
    await screen.findByLabelText("Search the Library");

    fireEvent.change(screen.getByLabelText("Search the Library"), {
      target: { value: "hydrating serum" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    const results = await screen.findByRole("list", { name: "Search results" });
    expect(within(results).getByText("91% match")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add Discovered.png" }));

    expect(submittedSourcesOf(container)).toEqual([
      {
        kind: "library_reference",
        assetId: "44444444-4444-4444-8444-444444444444",
        purpose: "benchmark_reference",
        selectionMethod: "semantic_search",
      },
    ]);
    expect(screen.queryByText(/semantic/iu)).toBeNull();
  });

  it("says plainly when a search matched nothing", async () => {
    renderSection(() => ({ success: true, intent: "search", results: [] }));
    await screen.findByLabelText("Search the Library");

    fireEvent.change(screen.getByLabelText("Search the Library"), {
      target: { value: "nothing like this" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "No approved references matched that search.",
    );
  });

  it("shows authored search feedback when the search degrades", async () => {
    renderSection(() => ({
      success: false,
      intent: "search",
      error: "Library search is unavailable.",
    }));
    await screen.findByLabelText("Search the Library");

    fireEvent.change(screen.getByLabelText("Search the Library"), {
      target: { value: "hydrating serum" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Library search is unavailable.",
    );
  });
});
