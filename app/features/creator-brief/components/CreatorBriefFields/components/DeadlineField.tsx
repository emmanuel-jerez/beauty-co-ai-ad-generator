import React from "react";

import { CREATOR_BRIEF_FIELDS } from "../CreatorBriefFields.fields";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The creator-brief deadline (product brief §7.3). A `datetime-local` input
 * submits a zone-less wall-clock value, and only the browser knows which zone
 * the person meant, so the visible input carries no `name` and the browser
 * converts its value to an instant that travels as the hidden `deadlineAt`.
 * The server accepts only zoned values, so the stored deadline can never be
 * shifted by the server process's own zone. The visible input declares that
 * it stands in for the hidden field, so a refused deadline lands here.
 */
export function DeadlineField() {
  const [local, setLocal] = React.useState("");
  return (
    <div className="grid gap-1 text-sm">
      <label className="grid gap-1">
        <span>{CREATOR_BRIEF_FIELDS.deadlineAt}</span>
        <input
          className={inputClass}
          type="datetime-local"
          required
          data-field-for="deadlineAt"
          value={local}
          onChange={(event) => setLocal(event.currentTarget.value)}
        />
      </label>
      <input type="hidden" name="deadlineAt" value={deadlineInstant(local)} />
    </div>
  );
}

/** The browser-zone instant for a `datetime-local` value, or "" when unset. */
function deadlineInstant(local: string): string {
  if (local === "") return "";
  const parsed = new Date(local);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}
