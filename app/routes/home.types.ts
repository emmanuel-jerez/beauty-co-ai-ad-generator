import type { AppAccessScope } from "~/schemas/access";

export interface HomeWorkflowSummary {
  readonly id: string;
  readonly deliverableLabel: string;
  readonly statusLabel: string;
  readonly startedAt: string;
  readonly href: string;
}

export interface HomeDashboardData {
  readonly canCreate: boolean;
  readonly canViewWorkflows: boolean;
  readonly activeWorkflowCount: number;
  readonly failedWorkflowCount: number;
  readonly temporaryOutputCount: number;
  readonly earliestTemporaryExpiry: string | null;
  readonly awaitingLibraryReviewCount: number | null;
  readonly recentWorkflows: readonly HomeWorkflowSummary[];
}

/**
 * What the home page shows about the signed-in person. Deliberately not the
 * whole authorization context: Neon's user UUID is a key the server works with,
 * and the browser has no use for it.
 */
export interface HomeLoaderData {
  readonly signedInAs: string;
  readonly scopes: readonly AppAccessScope[];
  readonly dashboard: HomeDashboardData;
}
