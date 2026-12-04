import React from "react";
import { Link } from "react-router";

import type { GovernedContextFieldsProps } from "../GovernedContextFields/GovernedContextFields.types";
import type { GenerationWorkspaceReadinessProps } from "./GenerationWorkspaceReadiness.types";

export const GENERATION_WORKSPACE_READINESS_ID = "generation-readiness";

/** Whether the browser has one selectable record for every governed input. */
export function isGenerationWorkspaceReady(
  context: GovernedContextFieldsProps,
): boolean {
  return (
    context.products.length > 0 &&
    context.audiences.length > 0 &&
    context.funnels.length > 0
  );
}

/**
 * Explains an incomplete workspace before someone reaches the request form.
 * The capability flag only chooses recovery copy; the configuration route and
 * generation commit boundary continue to authorize and validate server-side.
 */
export function GenerationWorkspaceReadiness({
  products,
  audiences,
  funnels,
  canConfigureGeneration,
  deliverableLabel,
}: GenerationWorkspaceReadinessProps): React.ReactElement | null {
  const missing = [
    ...(products.length === 0 ? ["product"] : []),
    ...(audiences.length === 0 ? ["audience"] : []),
    ...(funnels.length === 0 ? ["funnel"] : []),
  ];
  if (missing.length === 0) return null;

  const missingDescription = formatList(
    missing.map((label) => `an active ${label}`),
  );

  return (
    <section
      id={GENERATION_WORKSPACE_READINESS_ID}
      role="status"
      aria-labelledby="generation-readiness-heading"
      className="grid gap-2 rounded-lg border border-border bg-muted/50 p-4"
    >
      <h2 id="generation-readiness-heading" className="font-semibold">
        Generation setup required
      </h2>
      <p className="text-sm text-muted-foreground">
        Before you can generate {deliverableLabel}, this workspace needs{" "}
        {missingDescription}.
      </p>
      {canConfigureGeneration ? (
        <Link
          className="w-fit cursor-pointer text-sm font-medium underline underline-offset-4"
          to="/generation/configuration"
        >
          Open generation configuration
        </Link>
      ) : (
        <p className="text-sm font-medium">
          Ask an administrator to add the missing configuration.
        </p>
      )}
    </section>
  );
}

function formatList(items: readonly string[]): string {
  if (items.length === 1) return items[0] ?? "";
  if (items.length === 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1) ?? ""}`;
}
