import type {
  AssetProcessingStatus,
  AssetReferenceStatus,
} from "~/schemas/asset";

/**
 * The lifecycle product brief §10 requires the UI to expose, in the words an
 * employee reads. Exhaustive by construction: a status added to the shared
 * schema is a type error here rather than a blank badge.
 */
export const PROCESSING_STATUS_LABELS = {
  uploading: "Uploading",
  quarantined: "Quarantined",
  processing: "Processing",
  ready: "Ready",
  rejected: "Rejected",
} as const satisfies Record<AssetProcessingStatus, string>;

/**
 * What the asset's standing with the Library is called. The ingestion cards
 * only report this state; the separately authorized review queue is the
 * explicit surface that may change a candidate (invariant 2).
 */
export const REFERENCE_STATUS_LABELS = {
  none: "Not offered for review",
  candidate: "Awaiting review",
  approved: "In the Library",
  rejected: "Declined",
  superseded: "Superseded",
} as const satisfies Record<AssetReferenceStatus, string>;

export type AssetStatusTone = "neutral" | "active" | "success" | "destructive";

export interface AssetStatusPresentation {
  readonly label: string;
  readonly explanation: string;
  readonly tone: AssetStatusTone;
}

const PROCESSING_STATUS_PRESENTATIONS = {
  uploading: {
    label: "Uploading",
    explanation: "Waiting for the transfer to be confirmed.",
    tone: "neutral",
  },
  quarantined: {
    label: "Quarantined",
    explanation: "Held untrusted until processing picks it up.",
    tone: "neutral",
  },
  processing: {
    label: "Processing",
    explanation: "Being validated and re-encoded in an isolated sandbox.",
    tone: "active",
  },
  rejected: {
    label: "File rejected",
    explanation:
      "This file was rejected before it could be offered for review.",
    tone: "destructive",
  },
} as const satisfies Record<
  Exclude<AssetProcessingStatus, "ready">,
  AssetStatusPresentation
>;

const READY_STATUS_PRESENTATIONS = {
  none: {
    label: "Ready",
    explanation: "Validated with a safe preview. Not offered for review.",
    tone: "success",
  },
  candidate: {
    label: "Awaiting review",
    explanation: "Validated with a safe preview. Awaiting a Library decision.",
    tone: "active",
  },
  approved: {
    label: "Approved",
    explanation: "Validated and approved. Available in the Library.",
    tone: "success",
  },
  rejected: {
    label: "Declined",
    explanation: "Validated, then declined for the Library.",
    tone: "destructive",
  },
  superseded: {
    label: "Superseded",
    explanation: "Replaced by a newer approved Library reference.",
    tone: "neutral",
  },
} as const satisfies Record<AssetReferenceStatus, AssetStatusPresentation>;

/**
 * The card's prominent state and its explanation come from the same pair of
 * persisted facts. Processing remains visible as its own detail, while a
 * completed upload is named by the Library outcome an employee acts on.
 */
export function getAssetStatusPresentation(
  processingStatus: AssetProcessingStatus,
  referenceStatus: AssetReferenceStatus,
): AssetStatusPresentation {
  if (processingStatus === "ready") {
    return READY_STATUS_PRESENTATIONS[referenceStatus];
  }

  return PROCESSING_STATUS_PRESENTATIONS[processingStatus];
}
