import { CircleAlert } from "lucide-react";

import {
  generationRequestStep,
  generationRequestStepId,
} from "~/features/text-deliverables/request-steps";

import type { GenerationRequestStepProps } from "./GenerationRequestStep.types";

/**
 * One numbered section of the request sequence. The section is a focus
 * target so the step navigation and validation feedback can land a person on
 * it, and it never unmounts its children: entered values and source
 * selections survive moving between steps because nothing is hidden.
 */
export function GenerationRequestStep({
  formId,
  step,
  summary,
  issues = [],
  children,
}: GenerationRequestStepProps) {
  const descriptor = generationRequestStep(step);
  const id = generationRequestStepId(formId, step);
  const headingId = `${id}-heading`;
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={headingId}
      className="grid scroll-mt-6 gap-4 rounded-lg border border-border bg-card p-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <header className="grid gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full border border-border bg-muted text-sm font-semibold"
          >
            {descriptor.number}
          </span>
          <h2 id={headingId} className="text-xl font-semibold">
            {descriptor.title}
          </h2>
          <StepOptionalTag isVisible={descriptor.optional} />
        </div>
        <p className="text-sm text-muted-foreground">{summary}</p>
        <StepIssues issues={issues} />
      </header>
      {children}
    </section>
  );
}

function StepOptionalTag({ isVisible }: { readonly isVisible: boolean }) {
  if (!isVisible) return null;
  return (
    <span className="rounded-full border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
      Optional
    </span>
  );
}

/**
 * The step's own share of a refused start, beside the fields it names. The
 * alert itself lives in the review step; this repeats the reason where the
 * fix happens, in words rather than colour alone.
 */
function StepIssues({ issues }: { readonly issues: readonly string[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="mt-2 grid gap-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
      <p className="flex items-center gap-2 font-medium text-destructive">
        <CircleAlert aria-hidden="true" className="size-4" />
        Needs attention
      </p>
      <ul className="list-disc pl-5">
        {issues.map((issue, index) => (
          <li key={`${String(index)}-${issue}`}>{issue}</li>
        ))}
      </ul>
    </div>
  );
}
