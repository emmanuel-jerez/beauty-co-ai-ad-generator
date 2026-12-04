import type { RequestFieldLabels } from "~/features/text-deliverables/request-issues";
import type { TextDeliverableActionData } from "~/features/text-deliverables/workspace-action.server";

/** The authored refusal a request page renders after a start did not commit. */
export type GenerationStartFeedback = Extract<
  TextDeliverableActionData,
  { readonly success: false }
>;

export interface GenerationRequestFeedbackProps {
  /** The request form whose fields the issues name. */
  readonly formId: string;
  readonly feedback: GenerationStartFeedback | undefined;
  /** The visible labels of every field the form can submit. */
  readonly labels: RequestFieldLabels;
}
