import type { GenerationOutputContent } from "~/schemas/generation";

export type AdvertorialOutputContent = Extract<
  GenerationOutputContent,
  { readonly deliverableKind: "advertorial" }
>;

export interface AdvertorialOutputViewProps {
  readonly content: AdvertorialOutputContent;
}
