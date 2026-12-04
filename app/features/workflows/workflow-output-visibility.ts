/**
 * The bounded projection shared by every operational surface that names a
 * temporary-output deadline.
 */
export interface VisibleTemporaryOutputSummary {
  readonly generationWorkflowId: string;
  readonly outputCount: number;
  readonly earliestExpiry: Date;
}
