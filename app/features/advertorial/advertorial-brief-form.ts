import {
  readFormLines,
  readFormString,
  readOptionalFormInt,
  readOptionalFormString,
} from "~/features/text-deliverables/form-values";
import {
  generationBriefContextSchema,
  type GenerationBriefContext,
} from "~/schemas/generation";

export type AdvertorialBriefContext = Extract<
  GenerationBriefContext,
  { readonly deliverableKind: "advertorial" }
>;

/**
 * Map the structured advertorial request form (product brief §7.1: angle,
 * offer, structure, length, supporting claims, restrictions) onto the frozen
 * shared brief contract. List fields arrive one entry per line. The shared
 * schema is the only validation authority; this narrows its result back to
 * the advertorial member for callers that need the exact shape.
 */
export function parseAdvertorialBriefForm(
  form: FormData,
): AdvertorialBriefContext {
  const briefContext = generationBriefContextSchema.parse({
    deliverableKind: "advertorial",
    angle: readFormString(form, "angle"),
    ...optional("offer", readOptionalFormString(form, "offer")),
    ...optional("structure", readOptionalFormString(form, "structure")),
    ...optional(
      "targetWordCount",
      readOptionalFormInt(form, "targetWordCount"),
    ),
    supportingClaims: readFormLines(form, "supportingClaims"),
    restrictions: readFormLines(form, "restrictions"),
  });
  if (briefContext.deliverableKind !== "advertorial") {
    throw new Error("The advertorial form produced another deliverable kind.");
  }
  return briefContext;
}

function optional(
  key: string,
  value: string | number | undefined,
): Record<string, string | number> {
  return value === undefined ? {} : { [key]: value };
}
