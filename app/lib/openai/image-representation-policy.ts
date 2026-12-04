import type { ImageRepresentationKind } from "~/schemas/image-representation";

/**
 * The complete identity of one executable visual-profile contract.
 *
 * A deployment executes only its active contract. Work for another aggregate
 * version remains on the durable retry ladder until a compatible deployment
 * handles it or delivery exhaustion converges the obsolete job to failed.
 */
export interface ImageRepresentationExecutionContract {
  readonly kind: ImageRepresentationKind;
  readonly representationVersion: string;
  readonly schemaVersion: string;
  readonly promptVersion: string;
  readonly modelRouteVersion: string;
  readonly imageDetail: "low" | "high" | "original" | "auto";
  readonly maxOutputTokens: number;
}

/**
 * The app-owned identity of the visual representation produced by this code.
 *
 * A prompt, schema, detail policy, or model-route change bumps the matching
 * version and the aggregate representation version. The model name itself is
 * deployment configuration and is recorded on every artifact; changing it is
 * an evaluated route change and must accompany a version bump here.
 */
export const CURRENT_IMAGE_REPRESENTATION = {
  kind: "visual_profile",
  representationVersion: "visual-profile-v1",
  schemaVersion: "visual-profile-schema-v1",
  promptVersion: "visual-profile-prompt-v1",
  modelRouteVersion: "image-enrichment-route-v1",
  imageDetail: "high",
  maxOutputTokens: 4_000,
} as const satisfies ImageRepresentationExecutionContract;

/** The existing safe preview is bounded well below the upload's original. */
export const IMAGE_REPRESENTATION_MAX_RASTER_BYTES = 20 * 1024 * 1024;

/** One provider call's deadline; the workload gives persistence extra margin. */
export const IMAGE_REPRESENTATION_PROVIDER_TIMEOUT_MS = 90_000;

/** Small internal backlog, deliberately below the route's claim capacity. */
export const IMAGE_REPRESENTATION_RECONCILIATION_LIMIT = 24;
