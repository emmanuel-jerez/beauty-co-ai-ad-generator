// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  audienceIdSchema,
  funnelIdSchema,
  productIdSchema,
} from "~/schemas/generation-config";
import { generationWorkflowIdSchema } from "~/schemas/generation";
import { outboxEventIdSchema } from "~/schemas/outbox";

import type { Route } from "./+types/generation-workflow";
import GenerationWorkflowPage, { headers } from "./generation-workflow";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const workflowId = generationWorkflowIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const loaderData: Route.ComponentProps["loaderData"] = {
  workflow: {
    id: workflowId,
    createdByUserId: "22222222-2222-4222-8222-222222222222",
    deliverableKind: "advertorial",
    productId: productIdSchema.parse("33333333-3333-4333-8333-333333333333"),
    audienceId: audienceIdSchema.parse("44444444-4444-4444-8444-444444444444"),
    funnelId: funnelIdSchema.parse("55555555-5555-4555-8555-555555555555"),
    briefContext: {
      deliverableKind: "advertorial",
      angle: "The barrier story",
      supportingClaims: [],
      restrictions: [],
    },
    creatorBriefDeadlineAt: null,
    parentOutputId: null,
    iterationFeedback: null,
    launchOutboxEventId: outboxEventIdSchema.parse(
      "66666666-6666-4666-8666-666666666666",
    ),
    status: "running",
    executionBindingKind: "owned",
    sdkRunId: "wrun_1",
    cancelRequestedAt: null,
    cancelRequestedByUserId: null,
    failureCode: null,
    terminalAt: null,
    createdAt: new Date("2026-08-31T12:00:00.000Z"),
    updatedAt: new Date("2026-08-31T12:00:00.000Z"),
  },
  attempts: [],
  outputs: [],
  providerOperations: [],
  sources: [
    {
      kind: "library_reference",
      purpose: "benchmark_reference",
      selectionMethod: "exact",
      assetId: "77777777-7777-4777-8777-777777777777",
    },
  ],
  files: [],
};

function props(
  data: Route.ComponentProps["loaderData"] = loaderData,
): Route.ComponentProps {
  return {
    loaderData: data,
    params: { workflowId },
    matches: [
      {
        id: "root",
        params: { workflowId },
        pathname: "/",
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/protected",
        params: { workflowId },
        pathname: `/generation/${workflowId}`,
        data: undefined,
        loaderData: undefined,
        handle: undefined,
      },
      {
        id: "routes/generation-workflow",
        params: { workflowId },
        pathname: `/generation/${workflowId}`,
        data,
        loaderData: data,
        handle: undefined,
      },
    ],
  };
}

function renderWorkflow(
  data: Route.ComponentProps["loaderData"] = loaderData,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/generation/:workflowId",
      Component: (): React.ReactElement => (
        <GenerationWorkflowPage {...props(data)} />
      ),
    },
  ]);
  return render(<Stub initialEntries={[`/generation/${workflowId}`]} />);
}

describe("generation workflow status page", () => {
  it("shows durable status, bounded evidence counts, and cancellation while active", () => {
    vi.useFakeTimers();
    vi.spyOn(window, "setInterval");
    renderWorkflow();

    expect(
      screen.getByRole("heading", { name: "advertorial generation" }),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("running");
    expect(
      screen.getByRole("button", { name: "Cancel generation" }),
    ).not.toBeNull();
    expect(
      screen.getByText("Selected sources").parentElement?.textContent,
    ).toContain("1");
    expect(
      screen.getByText(/No attempt has cleared every gate yet/u),
    ).not.toBeNull();
    expect(window.setInterval).toHaveBeenCalled();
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

  it("shows authored terminal failure classification without a cancellation action", () => {
    renderWorkflow({
      ...loaderData,
      workflow: {
        ...loaderData.workflow,
        status: "failed",
        failureCode: "provider_unavailable",
        terminalAt: new Date("2026-08-31T20:05:00.000Z"),
      },
    });

    expect(
      screen.getByText("Failure classification: provider_unavailable"),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel generation" }),
    ).toBeNull();
  });
});
