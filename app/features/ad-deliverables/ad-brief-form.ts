import {
  readFormJson,
  readFormLines,
  readFormString,
  readOptionalFormInt,
  readOptionalFormString,
  TextDeliverableFormError,
} from "~/features/text-deliverables/form-values";
import { generationBriefContextSchema } from "~/schemas/generation";

import type {
  AdBriefContext,
  AdDeliverableKind,
} from "./ad-deliverables.types";

/**
 * Map the structured TOF/BOF request form (product brief §7.2: output mode,
 * quantity, placements, style and layout direction, offer, CTA, required
 * badges and claims, prohibited claims, overlay requirements) onto the frozen
 * shared brief contract. Placements arrive as the one JSON field the browser
 * builds from its placement rows; every other list field arrives one entry per
 * line. The shared schema is the only validation authority — it owns the
 * placement pair rule, the aspect-ratio match, the quantity bounds, and the
 * unique placement names — and this narrows its result back to the ad member
 * for callers that need the exact shape.
 */
export function parseAdBriefForm(
  kind: AdDeliverableKind,
  form: FormData,
): AdBriefContext {
  const quantity = readOptionalFormInt(form, "quantity");
  if (quantity === undefined) {
    throw new TextDeliverableFormError("quantity is required");
  }
  const briefContext = generationBriefContextSchema.parse({
    deliverableKind: kind,
    outputMode: readFormString(form, "outputMode"),
    quantity,
    placements: readFormJson(form, "placements"),
    ...optional(
      "styleDirection",
      readOptionalFormString(form, "styleDirection"),
    ),
    ...optional(
      "layoutDirection",
      readOptionalFormString(form, "layoutDirection"),
    ),
    ...optional("offer", readOptionalFormString(form, "offer")),
    callToAction: readFormString(form, "callToAction"),
    requiredBadges: readFormLines(form, "requiredBadges"),
    requiredClaims: readFormLines(form, "requiredClaims"),
    prohibitedClaims: readFormLines(form, "prohibitedClaims"),
    ...optional(
      "textOverlayRequirements",
      readOptionalFormString(form, "textOverlayRequirements"),
    ),
  });
  if (
    briefContext.deliverableKind !== "tof_ad" &&
    briefContext.deliverableKind !== "bof_ad"
  ) {
    throw new Error("The ad form produced a text deliverable kind.");
  }
  if (briefContext.deliverableKind !== kind) {
    throw new Error("The ad form produced another ad deliverable kind.");
  }
  return briefContext;
}

function optional(
  key: string,
  value: string | undefined,
): Record<string, string> {
  return value === undefined ? {} : { [key]: value };
}
