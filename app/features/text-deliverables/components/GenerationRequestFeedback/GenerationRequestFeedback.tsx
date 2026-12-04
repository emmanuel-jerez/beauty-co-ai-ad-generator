import React from "react";

import {
  describeRequestIssue,
  parseRequestIssue,
  requestIssueStep,
  type RequestFieldLabels,
  type RequestIssue,
} from "~/features/text-deliverables/request-issues";
import { generationRequestStep } from "~/features/text-deliverables/request-steps";

import type { GenerationRequestFeedbackProps } from "./GenerationRequestFeedback.types";
import {
  focusRequestIssueTarget,
  resolveRequestIssueTarget,
} from "./request-issue-focus";

/**
 * Why a start was refused, beside the primary action that was pressed, with
 * each issue named by the field's visible label. When feedback arrives the
 * first affected field receives focus and scrolls into view (the alert
 * itself when no issue names a field), and every issue keeps a "Go to"
 * control for the rest. Bounded and authored-safe throughout: field paths
 * and constraint messages, never submitted values.
 */
export function GenerationRequestFeedback({
  formId,
  feedback,
  labels,
}: GenerationRequestFeedbackProps) {
  const alertId = `${formId}-feedback`;
  const issues = React.useMemo(
    () => (feedback?.issues ?? []).map(parseRequestIssue),
    [feedback],
  );

  React.useEffect(() => {
    if (feedback === undefined) return;
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) return;
    const first = issues[0];
    const target =
      first === undefined
        ? document.getElementById(alertId)
        : resolveRequestIssueTarget(form, first);
    if (target !== null) focusRequestIssueTarget(target);
  }, [alertId, feedback, formId, issues]);

  const goTo = (issue: RequestIssue) => {
    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) return;
    const target = resolveRequestIssueTarget(form, issue);
    if (target !== null) focusRequestIssueTarget(target);
  };

  if (feedback === undefined) return null;
  return (
    <div
      id={alertId}
      role="alert"
      tabIndex={-1}
      className="grid gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <p className="font-medium text-destructive">{feedback.error}</p>
      <IssueList issues={issues} labels={labels} onGoTo={goTo} />
    </div>
  );
}

function IssueList({
  issues,
  labels,
  onGoTo,
}: {
  readonly issues: readonly RequestIssue[];
  readonly labels: RequestFieldLabels;
  readonly onGoTo: (issue: RequestIssue) => void;
}) {
  if (issues.length === 0) return null;
  return (
    <ul className="grid gap-1">
      {issues.map((issue, index) => (
        <li
          key={`${String(index)}-${issue.raw}`}
          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
        >
          <span>{describeRequestIssue(issue, labels)}</span>
          <GoToStepButton issue={issue} onGoTo={onGoTo} />
        </li>
      ))}
    </ul>
  );
}

function GoToStepButton({
  issue,
  onGoTo,
}: {
  readonly issue: RequestIssue;
  readonly onGoTo: (issue: RequestIssue) => void;
}) {
  const step = requestIssueStep(issue);
  if (step === "review") return null;
  return (
    <button
      type="button"
      className="cursor-pointer underline underline-offset-4"
      onClick={() => onGoTo(issue)}
    >
      Go to {generationRequestStep(step).title.toLowerCase()}
    </button>
  );
}
