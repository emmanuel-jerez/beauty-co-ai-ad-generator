import type {
  GenerationBriefContext,
  GenerationOutputContent,
} from "~/schemas/generation";

/** The two copy-and-image deliverables this feature family owns (plan MR-06). */
export type AdDeliverableKind = "tof_ad" | "bof_ad";

export type AdBriefContext = Extract<
  GenerationBriefContext,
  { readonly deliverableKind: AdDeliverableKind }
>;

export type AdOutputContent = Extract<
  GenerationOutputContent,
  { readonly deliverableKind: AdDeliverableKind }
>;

export type AdOutputItem = AdOutputContent["items"][number];

/** The authored, kind-specific words and paths one ad deliverable presents. */
export interface AdDeliverableDescriptor {
  readonly kind: AdDeliverableKind;
  /** Sentence-case noun phrase for headings and feedback, e.g. "Top-of-funnel ad". */
  readonly label: string;
  /** The registered request page's path root, e.g. `/tof-ad`. */
  readonly path: string;
  /** What the page produces and how, for the page header. */
  readonly workspaceDescription: string;
  /** What the creative brief step asks for, under its heading. */
  readonly briefSummary: string;
  /** Which sources help this deliverable, under the sources heading. */
  readonly sourceGuidance: string;
}
