import type React from "react";

import type { AssetUploadPolicy } from "~/components/AssetUploader/AssetUploader.types";
import type { RequestFieldLabels } from "~/features/text-deliverables/request-issues";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";
import type { GenerationWorkspaceData } from "~/lib/generation/workspace.server";
import type { GenerationSourcePurpose } from "~/schemas/generation";

/** The words one deliverable's request page is written in. */
export interface GenerationRequestDeliverable {
  /** Sentence-case noun phrase for the page heading, e.g. "Top-of-funnel ad". */
  readonly label: string;
  /** Lower-case form for running text and the primary action, e.g. "advertorial". */
  readonly lowerLabel: string;
  /** With its article, for the readiness notice, e.g. "an advertorial". */
  readonly withArticle: string;
  /** What the page produces and how, in one or two creator-facing sentences. */
  readonly description: string;
}

/** The deliverable-specific creative brief step. */
export interface GenerationRequestBrief {
  /** What the brief step asks for, shown under its heading. */
  readonly summary: string;
  /** Visible labels of the brief's fields, for validation feedback. */
  readonly labels: RequestFieldLabels;
  /** The deliverable's brief fields, rendered inside the request form. */
  readonly fields: React.ReactNode;
}

export interface GenerationRequestSources {
  /** Which sources help this deliverable, shown under the sources heading. */
  readonly guidance: string;
  /** The purpose a deliverable's sources most often carry, preselected per row. */
  readonly defaultPurpose: GenerationSourcePurpose;
}

/** The shared workspace read plus the upload limits the source picker restates. */
export type GenerationRequestWorkspace = GenerationWorkspaceData & {
  readonly upload: AssetUploadPolicy;
};

export interface GenerationRequestPageProps {
  /** The request form's id; the source picker and primary action name it. */
  readonly formId: string;
  readonly deliverable: GenerationRequestDeliverable;
  readonly workspace: GenerationRequestWorkspace;
  readonly brief: GenerationRequestBrief;
  readonly sources: GenerationRequestSources;
  /** The run page a recent run links to under this deliverable's path. */
  readonly runPathFor: (workflowId: string) => string;
  readonly actionData: TextDeliverableActionData | undefined;
}

export interface GenerationRequestReviewProps {
  readonly formId: string;
  /** Whether every governed input has an active option to choose. */
  readonly isReady: boolean;
  /** The primary action's task language, e.g. "Generate advertorial". */
  readonly actionLabel: string;
}
