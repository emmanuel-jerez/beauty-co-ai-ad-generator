import {
  GENERATION_REQUEST_STEPS,
  generationRequestStepId,
  type GenerationRequestStepDescriptor,
} from "~/features/text-deliverables/request-steps";

import type { GenerationRequestStepNavProps } from "./GenerationRequestStepNav.types";

/**
 * The sequence at a glance: one in-page link per step, in order, so a person
 * can say what the page asks for before filling anything in and can jump
 * between steps by keyboard. Plain fragment links on purpose — every step is
 * already on the page, so no route changes.
 */
export function GenerationRequestStepNav({
  formId,
}: GenerationRequestStepNavProps) {
  return (
    <nav aria-label="Request steps">
      <ol className="flex flex-wrap items-center gap-2 text-sm">
        {GENERATION_REQUEST_STEPS.map((step) => (
          <li key={step.key}>
            <a
              href={`#${generationRequestStepId(formId, step.key)}`}
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1 font-medium hover:bg-muted"
            >
              <span className="text-muted-foreground">
                {String(step.number)}.
              </span>
              {step.title}
              <StepOptionalSuffix step={step} />
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function StepOptionalSuffix({
  step,
}: {
  readonly step: GenerationRequestStepDescriptor;
}) {
  if (!step.optional) return null;
  return <span className="text-muted-foreground">(optional)</span>;
}
