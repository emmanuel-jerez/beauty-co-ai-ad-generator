import type { WorkspaceNavigationItem } from "./WorkspaceNavigation.types";

/**
 * The shell's navigation (product brief §21): Home, the Workflow Center, the
 * four standalone deliverable workspaces, and the Library. Journeys,
 * Approvals, Exports, and Administration join as their phases deliver them.
 * Every path here is registered behind the protected layout in
 * `app/routes.ts`; `app/features/workflows/workflow-deliverables.test.ts`
 * holds this list equal to that registry so a renamed route cannot leave a
 * dead link in the header.
 */
export const WORKSPACE_NAVIGATION_ITEMS: readonly WorkspaceNavigationItem[] = [
  { label: "Home", to: "/" },
  { label: "Workflows", to: "/workflows" },
  { label: "Advertorial", to: "/advertorial" },
  { label: "Creator brief", to: "/creator-brief" },
  { label: "TOF ad", to: "/tof-ad" },
  { label: "BOF ad", to: "/bof-ad" },
  { label: "Library", to: "/library" },
];
