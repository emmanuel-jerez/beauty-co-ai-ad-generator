import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { WORKSPACE_NAVIGATION_ITEMS } from "~/components/WorkspaceNavigation/WorkspaceNavigation.items";
import { AD_DELIVERABLES } from "~/features/ad-deliverables/ad-deliverable-copy";
import { readRouteRegistry } from "~/routes/routes-registry";
import { GENERATION_DELIVERABLE_KINDS } from "~/schemas/generation";

import {
  parseGenerationDeliverableKind,
  WORKFLOW_DELIVERABLES,
  workflowRunPath,
} from "./workflow-deliverables";

/**
 * Three surfaces spell the deliverable paths: the route registry, the ad
 * slices' own descriptors, and this cross-deliverable map the Workflow Center
 * and the shell navigation link through. A path renamed in one of them is a
 * dead deep link in the others, and no render test would notice, so this
 * suite holds all three equal by reading the registry the way the route
 * guardrails do.
 */
const HERE: string = dirname(fileURLToPath(import.meta.url));
const protectedPaths: Set<string> = new Set(
  readRouteRegistry(
    readFileSync(resolve(HERE, "../../routes.ts"), "utf8"),
  ).protectedRoutes.map((route) => route.path ?? "/"),
);

describe("workflow deliverables", () => {
  it("describes every deliverable kind the shared vocabulary names", () => {
    expect(Object.keys(WORKFLOW_DELIVERABLES).sort()).toEqual(
      [...GENERATION_DELIVERABLE_KINDS].sort(),
    );
    for (const kind of GENERATION_DELIVERABLE_KINDS) {
      expect(WORKFLOW_DELIVERABLES[kind].kind).toBe(kind);
      expect(WORKFLOW_DELIVERABLES[kind].label.length).toBeGreaterThan(0);
    }
  });

  it("names request pages and run pages that are registered behind the wall", () => {
    for (const deliverable of Object.values(WORKFLOW_DELIVERABLES)) {
      const workspace = deliverable.workspacePath.replace(/^\//u, "");
      expect(protectedPaths.has(workspace), workspace).toBe(true);
      expect(
        protectedPaths.has(`${workspace}/:workflowId`),
        `${workspace}/:workflowId`,
      ).toBe(true);
    }
    expect(protectedPaths.has("workflows")).toBe(true);
  });

  it("agrees with the ad slices' own path descriptors", () => {
    for (const descriptor of Object.values(AD_DELIVERABLES)) {
      expect(WORKFLOW_DELIVERABLES[descriptor.kind].workspacePath).toBe(
        descriptor.path,
      );
      expect(WORKFLOW_DELIVERABLES[descriptor.kind].label).toBe(
        descriptor.label,
      );
    }
  });

  it("builds a run's deep link under its request page", () => {
    expect(
      workflowRunPath("bof_ad", "11111111-1111-4111-8111-111111111111"),
    ).toBe("/bof-ad/11111111-1111-4111-8111-111111111111");
  });

  it("narrows a persisted kind and refuses anything else", () => {
    expect(parseGenerationDeliverableKind("creator_brief")).toBe(
      "creator_brief",
    );
    expect(parseGenerationDeliverableKind("poster")).toBeUndefined();
    expect(parseGenerationDeliverableKind(null)).toBeUndefined();
  });
});

describe("workspace navigation", () => {
  it("links only to registered protected pages", () => {
    for (const item of WORKSPACE_NAVIGATION_ITEMS) {
      const path = item.to === "/" ? "/" : item.to.replace(/^\//u, "");
      expect(protectedPaths.has(path), item.to).toBe(true);
    }
  });

  it("reaches the Workflow Center and every deliverable workspace", () => {
    const destinations = new Set(WORKSPACE_NAVIGATION_ITEMS.map((i) => i.to));
    expect(destinations.has("/workflows")).toBe(true);
    for (const deliverable of Object.values(WORKFLOW_DELIVERABLES)) {
      expect(destinations.has(deliverable.workspacePath)).toBe(true);
    }
  });
});
