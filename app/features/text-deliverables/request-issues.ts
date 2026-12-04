import {
  generationRequestStepForField,
  type GenerationRequestStepKey,
} from "./request-steps";

/**
 * One bounded, authored-safe issue the request action returned, read back
 * into the field it names. The action emits exactly two shapes: the shared
 * schema's `path: message` (`targetWordCount: Too small…`,
 * `placements.0.pixelHeight: must supply…`) and the form reader's
 * `<field> is|must …` sentences (`quantity is required`). Anything else is a
 * general message with no field and is shown beside the primary action only.
 */
export interface RequestIssue {
  readonly raw: string;
  readonly path: readonly string[];
  readonly message: string;
}

// Submitted field names are camelCase, so a field token starts lowercase; a
// capitalized sentence such as "Invalid input: …" is a general message.
const SCHEMA_ISSUE = /^([a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*): (.+)$/su;
const FORM_ISSUE = /^([a-z][A-Za-z0-9_]*) ((?:is|must) .+)$/su;

export function parseRequestIssue(raw: string): RequestIssue {
  const schema = SCHEMA_ISSUE.exec(raw);
  if (schema?.[1] !== undefined && schema[2] !== undefined) {
    return { raw, path: schema[1].split("."), message: schema[2] };
  }
  const form = FORM_ISSUE.exec(raw);
  if (form?.[1] !== undefined && form[2] !== undefined) {
    return { raw, path: [form[1]], message: form[2] };
  }
  return { raw, path: [], message: raw };
}

/**
 * The visible label for a field path, or `undefined` when the form has no
 * such field, in which case the raw path is shown rather than invented copy.
 */
export type RequestFieldLabels = (
  path: readonly string[],
) => string | undefined;

/** Labels for flat fields, keyed by the submitted field name. */
export function fieldLabelsFrom(
  labels: Readonly<Record<string, string>>,
): RequestFieldLabels {
  return (path) => {
    const root = path[0];
    if (root === undefined || !Object.hasOwn(labels, root)) return undefined;
    return labels[root];
  };
}

/** The first label any source knows, so one form composes its sections' labels. */
export function composeFieldLabels(
  ...sources: readonly RequestFieldLabels[]
): RequestFieldLabels {
  return (path) => {
    for (const source of sources) {
      const label = source(path);
      if (label !== undefined) return label;
    }
    return undefined;
  };
}

/** "Target word count (optional): Too small…" — the issue as a person reads it. */
export function describeRequestIssue(
  issue: RequestIssue,
  labels: RequestFieldLabels,
): string {
  if (issue.path.length === 0) return issue.message;
  const label = labels(issue.path) ?? issue.path.join(".");
  return `${label}: ${issue.message}`;
}

export function requestIssueStep(
  issue: RequestIssue,
): GenerationRequestStepKey {
  return generationRequestStepForField(issue.path);
}
