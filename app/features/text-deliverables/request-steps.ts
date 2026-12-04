import { GOVERNED_CONTEXT_FIELDS } from "./components/GovernedContextFields/GovernedContextFields.fields";

/**
 * The desktop sequence every standalone request page presents (product brief
 * §6.4, §21): the governed campaign context, the deliverable's creative
 * brief, optional sources, then review and generation. One vocabulary feeds
 * the step navigation, each step section, and the validation feedback that
 * returns a person to the step a refused field belongs to.
 */
export type GenerationRequestStepKey =
  "context" | "brief" | "sources" | "review";

export interface GenerationRequestStepDescriptor {
  readonly key: GenerationRequestStepKey;
  readonly number: number;
  readonly title: string;
  /** Whether a request may start without this step being completed. */
  readonly optional: boolean;
}

const STEPS = {
  context: {
    key: "context",
    number: 1,
    title: "Campaign context",
    optional: false,
  },
  brief: { key: "brief", number: 2, title: "Creative brief", optional: false },
  sources: { key: "sources", number: 3, title: "Sources", optional: true },
  review: {
    key: "review",
    number: 4,
    title: "Review and generate",
    optional: false,
  },
} as const satisfies Record<
  GenerationRequestStepKey,
  GenerationRequestStepDescriptor
>;

export const GENERATION_REQUEST_STEPS: readonly GenerationRequestStepDescriptor[] =
  [STEPS.context, STEPS.brief, STEPS.sources, STEPS.review];

export function generationRequestStep(
  key: GenerationRequestStepKey,
): GenerationRequestStepDescriptor {
  return STEPS[key];
}

/** The DOM id of one step section, scoped to the request form it serves. */
export function generationRequestStepId(
  formId: string,
  key: GenerationRequestStepKey,
): string {
  return `${formId}-step-${key}`;
}

const CONTEXT_FIELD_NAMES: ReadonlySet<string> = new Set(
  Object.keys(GOVERNED_CONTEXT_FIELDS),
);

/**
 * Which step a submitted field lives in. The governed references are the
 * context step, the hidden `sources` field is the sources step, a message
 * with no field belongs beside the primary action, and everything else is a
 * brief field of whichever deliverable rendered the form.
 */
export function generationRequestStepForField(
  path: readonly string[],
): GenerationRequestStepKey {
  const root = path[0];
  if (root === undefined) return "review";
  if (CONTEXT_FIELD_NAMES.has(root)) return "context";
  if (root === "sources") return "sources";
  return "brief";
}
