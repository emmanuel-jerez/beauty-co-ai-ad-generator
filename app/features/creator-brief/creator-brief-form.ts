import {
  readFormDateTime,
  readFormLines,
  readFormString,
  readOptionalFormInt,
} from "~/features/text-deliverables/form-values";
import { TextDeliverableFormError } from "~/features/text-deliverables/form-values";
import {
  generationBriefContextSchema,
  type GenerationBriefContext,
} from "~/schemas/generation";

export type CreatorBriefContext = Extract<
  GenerationBriefContext,
  { readonly deliverableKind: "creator_brief" }
>;

/**
 * Map the structured creator-brief request form (product brief §7.3: angle,
 * platform, target duration, format, deadline, talking points, required
 * shots, required and prohibited claims, CTA) onto the frozen shared brief
 * contract. The deadline stays structured workflow metadata: the commit
 * boundary mirrors it into its own column, never into prompt-only prose. List
 * fields arrive one entry per line; the shared schema is the only validation
 * authority.
 */
export function parseCreatorBriefForm(form: FormData): CreatorBriefContext {
  const targetDurationSeconds = readOptionalFormInt(
    form,
    "targetDurationSeconds",
  );
  if (targetDurationSeconds === undefined) {
    throw new TextDeliverableFormError("targetDurationSeconds is required");
  }
  const briefContext = generationBriefContextSchema.parse({
    deliverableKind: "creator_brief",
    angle: readFormString(form, "angle"),
    platform: readFormString(form, "platform"),
    targetDurationSeconds,
    deliverableFormat: readFormString(form, "deliverableFormat"),
    deadlineAt: readFormDateTime(form, "deadlineAt"),
    talkingPoints: readFormLines(form, "talkingPoints"),
    requiredShots: readFormLines(form, "requiredShots"),
    requiredClaims: readFormLines(form, "requiredClaims"),
    prohibitedClaims: readFormLines(form, "prohibitedClaims"),
    callToAction: readFormString(form, "callToAction"),
  });
  if (briefContext.deliverableKind !== "creator_brief") {
    throw new Error(
      "The creator-brief form produced another deliverable kind.",
    );
  }
  return briefContext;
}
