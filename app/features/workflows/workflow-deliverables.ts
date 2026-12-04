import {
  generationDeliverableKindSchema,
  type GenerationDeliverableKind,
} from "~/schemas/generation";

/**
 * The words and paths the Workflow Center uses for every standalone
 * deliverable (product brief §6.4, §6.5). The four request pages and their run
 * pages are registered in `app/routes.ts` behind the protected layout; this
 * map is the one place the cross-deliverable surface names them, and
 * `workflow-deliverables.test.ts` holds it equal to the registry and to the
 * ad slices' own descriptors so a renamed path cannot leave a dead deep link.
 */
export interface WorkflowDeliverableDescriptor {
  readonly kind: GenerationDeliverableKind;
  /** Sentence-case noun phrase for headings and rows, e.g. "Top-of-funnel ad". */
  readonly label: string;
  /** The protected request page, e.g. `/tof-ad`; runs live at `<path>/<id>`. */
  readonly workspacePath: string;
}

export const WORKFLOW_DELIVERABLES: Readonly<
  Record<GenerationDeliverableKind, WorkflowDeliverableDescriptor>
> = {
  advertorial: {
    kind: "advertorial",
    label: "Advertorial",
    workspacePath: "/advertorial",
  },
  creator_brief: {
    kind: "creator_brief",
    label: "Creator brief",
    workspacePath: "/creator-brief",
  },
  tof_ad: {
    kind: "tof_ad",
    label: "Top-of-funnel ad",
    workspacePath: "/tof-ad",
  },
  bof_ad: {
    kind: "bof_ad",
    label: "Bottom-of-funnel ad",
    workspacePath: "/bof-ad",
  },
};

/** The authenticated deep link to one run's own deliverable page. */
export function workflowRunPath(
  kind: GenerationDeliverableKind,
  workflowId: string,
): string {
  return `${WORKFLOW_DELIVERABLES[kind].workspacePath}/${workflowId}`;
}

/**
 * Narrow a persisted `deliverable_kind` to the shared vocabulary. The column
 * is CHECK-constrained to these four values, so `undefined` here means a
 * vocabulary drift between the schema and the database, never user input.
 */
export function parseGenerationDeliverableKind(
  value: unknown,
): GenerationDeliverableKind | undefined {
  const parsed = generationDeliverableKindSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
