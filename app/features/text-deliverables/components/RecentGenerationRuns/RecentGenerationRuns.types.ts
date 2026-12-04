/** One of this creator's runs, as the shared workspace read returns it. */
export interface RecentGenerationRun {
  readonly id: string;
  readonly status: string;
  readonly createdAt: Date;
}

export interface RecentGenerationRunsProps {
  /** Lower-case deliverable noun for the heading and empty state, e.g. "advertorial". */
  readonly lowerLabel: string;
  readonly rows: readonly RecentGenerationRun[];
  /** The run's own page under this deliverable's path. */
  readonly runPathFor: (workflowId: string) => string;
}
