import type { GenerationWorkflowReadModel } from "~/lib/generation/workspace.server";

import type {
  AdBriefContext,
  AdOutputContent,
} from "../../ad-deliverables.types";

/** One published private file, with the exact-path short-lived read the loader minted. */
export type AdGalleryFile = GenerationWorkflowReadModel["files"][number];

export interface AdOutputGalleryProps {
  readonly brief: AdBriefContext;
  readonly outputId: string;
  readonly content: AdOutputContent;
  readonly files: readonly AdGalleryFile[];
}
