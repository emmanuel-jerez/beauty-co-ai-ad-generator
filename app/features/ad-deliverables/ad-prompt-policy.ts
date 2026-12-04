import {
  configVersionLabelSchema,
  governedTextSchema,
  type ConfigVersionLabel,
} from "~/schemas/generation-config";

import type { AdDeliverableKind } from "./ad-deliverables.types";

/**
 * One ad deliverable's versioned prompt policy (plan MR-06): the feature-owned
 * default an administrator provisions through the audited configuration
 * surface as a `prompt_templates` row plus its first active `prompt_versions`
 * row. The runtime kernel reads only the governed database records — this
 * module is the reviewable source those records are provisioned from, and a
 * documented non-production default until the representative evaluation gate
 * selects production policy (plan decision D-P3-5).
 */
export interface AdPromptPolicy {
  readonly deliverableKind: AdDeliverableKind;
  readonly templateName: string;
  readonly versionLabel: ConfigVersionLabel;
  readonly content: string;
}

/**
 * Fail at module load, not at provisioning time, when a policy no longer fits
 * the governed configuration contracts it must be provisioned through.
 */
export function validatedAdPromptPolicy(policy: {
  readonly deliverableKind: AdDeliverableKind;
  readonly templateName: string;
  readonly versionLabel: string;
  readonly content: string;
}): AdPromptPolicy {
  return {
    deliverableKind: policy.deliverableKind,
    templateName: policy.templateName,
    versionLabel: configVersionLabelSchema.parse(policy.versionLabel),
    content: governedTextSchema.parse(policy.content),
  };
}
