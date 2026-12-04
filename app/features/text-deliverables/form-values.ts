import { ZodError } from "zod";

/**
 * Form-value readers for the two text-first deliverable request forms (plan
 * MR-05). They turn one submitted `FormData` into the plain values the shared
 * Zod contracts in `app/schemas/generation.ts` validate; nothing here is a
 * second validation authority. A malformed value throws
 * `TextDeliverableFormError`, which the route actions classify as a 400 with
 * authored feedback rather than a server failure.
 */
export class TextDeliverableFormError extends Error {}

/** 400 for a caller mistake, null for everything that must stay a failure. */
export function textDeliverableFormErrorStatus(error: unknown): 400 | null {
  return error instanceof TextDeliverableFormError || error instanceof ZodError
    ? 400
    : null;
}

/**
 * Bounded, authored-safe field feedback from a shared-schema failure: field
 * paths and Zod's own constraint messages, never submitted values.
 */
export function briefFormIssues(error: ZodError): readonly string[] {
  const issues = error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return path === "" ? issue.message : `${path}: ${issue.message}`;
  });
  return issues.slice(0, 8);
}

export function readFormString(form: FormData, name: string): string {
  const value = form.get(name);
  if (typeof value !== "string" || value.trim() === "") {
    throw new TextDeliverableFormError(`${name} is required`);
  }
  return value.trim();
}

export function readOptionalFormString(
  form: FormData,
  name: string,
): string | undefined {
  const value = form.get(name);
  if (value === null) return undefined;
  if (typeof value !== "string") {
    throw new TextDeliverableFormError(`${name} must be text`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** One entry per non-blank line, for the list-shaped textarea fields. */
export function readFormLines(form: FormData, name: string): string[] {
  const value = form.get(name);
  if (value === null) return [];
  if (typeof value !== "string") {
    throw new TextDeliverableFormError(`${name} must be text`);
  }
  return value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export function readOptionalFormInt(
  form: FormData,
  name: string,
): number | undefined {
  const value = readOptionalFormString(form, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new TextDeliverableFormError(`${name} must be a whole number`);
  }
  return parsed;
}

const ZONED_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const ZONELESS_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/u;

/**
 * Read an instant and normalize it to UTC ISO. Only a value that carries its
 * own zone (`Z` or an offset) is accepted: a zone-less wall-clock value such
 * as the raw `datetime-local` form `YYYY-MM-DDTHH:mm` would be resolved in the
 * server process's zone, so the stored instant would depend on where the code
 * runs. The browser owns that conversion (`DeadlineField`), and this reader
 * refuses the ambiguous form with feedback that names the field.
 */
export function readFormDateTime(form: FormData, name: string): string {
  const value = readFormString(form, name);
  if (ZONELESS_DATE_TIME.test(value)) {
    throw new TextDeliverableFormError(`${name} must include its time zone`);
  }
  const parsed = ZONED_DATE_TIME.test(value) ? new Date(value) : undefined;
  if (parsed === undefined || Number.isNaN(parsed.getTime())) {
    throw new TextDeliverableFormError(`${name} must be a valid date and time`);
  }
  return parsed.toISOString();
}

export function readFormJson(form: FormData, name: string): unknown {
  const value = form.get(name);
  if (typeof value !== "string" || value === "") {
    throw new TextDeliverableFormError(`${name} is required`);
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new TextDeliverableFormError(`${name} must be valid JSON`);
  }
}
