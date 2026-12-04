import type {
  RetrievalEnvironment,
  RetrievalProjectionOperationId,
} from "~/schemas/retrieval-projection";
import {
  retrievalEnvironmentSchema,
  retrievalProjectionOperationIdSchema,
} from "~/schemas/retrieval-projection";

/** One provider-heavy item keeps the five-minute route inside its 300s budget. */
export const RETRIEVAL_PROJECTION_RECONCILIATION_LIMIT = 1;
export const RETRIEVAL_PROJECTION_PROVIDER_TIMEOUT_MS = 90_000;
export const RETRIEVAL_PROJECTION_MAX_ATTEMPTS = 5;
export const RETRIEVAL_PROJECTION_CLAIM_TIMEOUT_MS = 5 * 60 * 1_000;
/** Exhausted transient episodes reopen slowly instead of becoming permanent. */
export const RETRIEVAL_PROJECTION_FAILED_RETRY_DELAY_MS = 15 * 60 * 1_000;

const RETRIEVAL_PROJECTION_FILENAME_PREFIX = "beauty-co-library-";
const RETRIEVAL_PROJECTION_FILENAME_SUFFIX = ".md";

/** Filename is product/purpose scoped and ends in a fixed-width operation UUID. */
export function retrievalProjectionFilename(input: {
  readonly environment: RetrievalEnvironment;
  readonly operationId: RetrievalProjectionOperationId;
}): string {
  return `${RETRIEVAL_PROJECTION_FILENAME_PREFIX}${input.environment}-${input.operationId}${RETRIEVAL_PROJECTION_FILENAME_SUFFIX}`;
}

/** Exact ownership parser; environment prefixes such as preview/preview-mr never overlap. */
export function parseRetrievalProjectionFilename(filename: string):
  | {
      readonly environment: RetrievalEnvironment;
      readonly operationId: RetrievalProjectionOperationId;
    }
  | undefined {
  if (
    !filename.startsWith(RETRIEVAL_PROJECTION_FILENAME_PREFIX) ||
    !filename.endsWith(RETRIEVAL_PROJECTION_FILENAME_SUFFIX)
  ) {
    return undefined;
  }
  const stem = filename.slice(
    RETRIEVAL_PROJECTION_FILENAME_PREFIX.length,
    -RETRIEVAL_PROJECTION_FILENAME_SUFFIX.length,
  );
  const operationSeparator = stem.length - 37;
  if (operationSeparator <= 0 || stem[operationSeparator] !== "-") {
    return undefined;
  }
  const environment = retrievalEnvironmentSchema.safeParse(
    stem.slice(0, operationSeparator),
  );
  const operationId = retrievalProjectionOperationIdSchema.safeParse(
    stem.slice(operationSeparator + 1),
  );
  if (!environment.success || !operationId.success) return undefined;
  return { environment: environment.data, operationId: operationId.data };
}

export const RETRIEVAL_ATTRIBUTE_KEYS = {
  environment: "beauty_co_environment",
  projectionId: "beauty_co_projection_id",
  operationId: "beauty_co_operation_id",
  assetId: "asset_id",
  representationId: "representation_id",
  sourceChecksum: "source_checksum",
  representationVersion: "representation_version",
  purpose: "purpose",
  approvalState: "approval_state",
} as const;
