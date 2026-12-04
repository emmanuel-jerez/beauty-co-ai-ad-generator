import {
  requestIssueStep,
  type RequestIssue,
} from "~/features/text-deliverables/request-issues";
import { generationRequestStepId } from "~/features/text-deliverables/request-steps";

/**
 * The element a person should land on for one issue, in order of precision:
 * a visible control that declares it stands in for the field
 * (`data-field-for`, longest matching path prefix first — so
 * `placements.0.pixelHeight` reaches that placement's height input while the
 * hidden JSON field stays hidden), else the form control of that name, else
 * the step section the field belongs to. The search is scoped to the page's
 * main region because the source picker is a sibling of the form.
 */
export function resolveRequestIssueTarget(
  form: HTMLFormElement,
  issue: RequestIssue,
): HTMLElement | null {
  const scope: ParentNode = form.closest("main") ?? form.ownerDocument;
  for (let length = issue.path.length; length > 0; length -= 1) {
    const key = issue.path.slice(0, length).join(".");
    const standIn = scope.querySelector(`[data-field-for~="${key}"]`);
    if (standIn instanceof HTMLElement) return standIn;
  }
  const root = issue.path[0];
  if (root !== undefined) {
    const control = form.elements.namedItem(root);
    if (isFocusableControl(control)) return control;
  }
  return form.ownerDocument.getElementById(
    generationRequestStepId(form.id, requestIssueStep(issue)),
  );
}

function isFocusableControl(
  element: Element | RadioNodeList | null,
): element is HTMLElement {
  if (element instanceof HTMLInputElement) {
    return element.type !== "hidden" && !element.disabled;
  }
  return (
    (element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement) &&
    !element.disabled
  );
}

/** Move focus and bring the target into the middle of the viewport. */
export function focusRequestIssueTarget(target: HTMLElement): void {
  target.focus({ preventScroll: true });
  if (typeof target.scrollIntoView === "function") {
    target.scrollIntoView({ block: "center" });
  }
}
