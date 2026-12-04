// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { createRoutesStub } from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import { GovernedContextFields } from "../GovernedContextFields/GovernedContextFields";
import type { GovernedContextFieldsProps } from "../GovernedContextFields/GovernedContextFields.types";
import {
  GenerationWorkspaceReadiness,
  isGenerationWorkspaceReady,
} from "./GenerationWorkspaceReadiness";

afterEach(() => cleanup());

type GovernedContextKind = "product" | "audience" | "funnel";

interface MissingContextCase {
  readonly kind: GovernedContextKind;
  readonly label: string;
}

const MISSING_CONTEXT_CASES: readonly MissingContextCase[] = [
  { kind: "product", label: "Product" },
  { kind: "audience", label: "Audience" },
  { kind: "funnel", label: "Funnel" },
];

const configuredContext: GovernedContextFieldsProps = {
  products: [{ id: "product-1", name: "Neck Cream" }],
  audiences: [{ id: "audience-1", name: "Women 40+" }],
  funnels: [{ id: "funnel-1", name: "Shop" }],
};

function contextMissing(kind: GovernedContextKind): GovernedContextFieldsProps {
  switch (kind) {
    case "product":
      return { ...configuredContext, products: [] };
    case "audience":
      return { ...configuredContext, audiences: [] };
    case "funnel":
      return { ...configuredContext, funnels: [] };
  }
}

function renderReadiness(
  context: GovernedContextFieldsProps,
  canConfigureGeneration: boolean,
): ReturnType<typeof render> {
  const Stub = createRoutesStub([
    {
      path: "/advertorial",
      Component: (): React.ReactElement => (
        <main>
          <GenerationWorkspaceReadiness
            {...context}
            canConfigureGeneration={canConfigureGeneration}
            deliverableLabel="an advertorial"
          />
          <form>
            <GovernedContextFields {...context} />
          </form>
        </main>
      ),
    },
  ]);
  return render(<Stub initialEntries={["/advertorial"]} />);
}

describe("generation workspace readiness", () => {
  it("stays out of the way when every governed option is available", () => {
    renderReadiness(configuredContext, false);

    expect(isGenerationWorkspaceReady(configuredContext)).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
    for (const field of MISSING_CONTEXT_CASES) {
      const select = screen.getByLabelText(field.label);
      expect(select).toBeInstanceOf(HTMLSelectElement);
      if (!(select instanceof HTMLSelectElement)) {
        throw new Error(`expected the ${field.label} select`);
      }
      expect(select.disabled).toBe(false);
    }
  });

  for (const field of MISSING_CONTEXT_CASES) {
    it(`gives an administrator a direct recovery path when ${field.kind} configuration is missing`, () => {
      const context = contextMissing(field.kind);
      renderReadiness(context, true);

      expect(isGenerationWorkspaceReady(context)).toBe(false);
      expect(
        screen.getByRole("status", { name: "Generation setup required" })
          .textContent,
      ).toContain(`an active ${field.kind}`);
      expect(
        screen
          .getByRole("link", { name: "Open generation configuration" })
          .getAttribute("href"),
      ).toBe("/generation/configuration");
      expect(screen.queryByText(/Ask an administrator/u)).toBeNull();
    });

    it(`gives a non-administrator actionable guidance without a ${field.kind} administration control`, () => {
      const context = contextMissing(field.kind);
      renderReadiness(context, false);

      expect(
        screen.getByText(
          "Ask an administrator to add the missing configuration.",
        ),
      ).not.toBeNull();
      expect(
        screen.queryByRole("link", { name: "Open generation configuration" }),
      ).toBeNull();
      const select = screen.getByLabelText(field.label);
      expect(select).toBeInstanceOf(HTMLSelectElement);
      if (!(select instanceof HTMLSelectElement)) {
        throw new Error(`expected the ${field.label} select`);
      }
      expect(select.disabled).toBe(true);
      expect(
        screen.getByRole("option", {
          name: `No active ${field.kind} options`,
        }),
      ).not.toBeNull();
    });
  }
});
