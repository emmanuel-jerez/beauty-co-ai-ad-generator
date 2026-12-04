import type React from "react";

import type { GenerationRequestStepKey } from "~/features/text-deliverables/request-steps";

export interface GenerationRequestStepProps {
  /** The request form this step serves; scopes the section's id. */
  readonly formId: string;
  readonly step: GenerationRequestStepKey;
  /** One or two sentences saying what the step asks for and why. */
  readonly summary: string;
  /** Validation issues that belong to this step, already in human words. */
  readonly issues?: readonly string[];
  readonly children: React.ReactNode;
}
