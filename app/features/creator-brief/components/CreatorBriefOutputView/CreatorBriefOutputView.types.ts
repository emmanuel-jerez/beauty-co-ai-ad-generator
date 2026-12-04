import type { GenerationOutputContent } from "~/schemas/generation";

export type CreatorBriefOutputContent = Extract<
  GenerationOutputContent,
  { readonly deliverableKind: "creator_brief" }
>;

export interface CreatorBriefOutputViewProps {
  readonly content: CreatorBriefOutputContent;
  /** §7.3's structured deadline from the workflow row, never prompt prose. */
  readonly deadlineAt: Date | null;
}
