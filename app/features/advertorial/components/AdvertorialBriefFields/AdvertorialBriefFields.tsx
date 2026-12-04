import clsx from "clsx";

import { ADVERTORIAL_BRIEF_FIELDS } from "./AdvertorialBriefFields.fields";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The structured advertorial campaign context (product brief §7.1). Values
 * are uncontrolled: the route action reads them from the submitted form and
 * validates through the shared brief contract, so a refresh or a failed
 * submit never loses the browser's own field state.
 */
export function AdvertorialBriefFields() {
  return (
    <div className="grid gap-4">
      <label className="grid gap-1 text-sm">
        <span>{ADVERTORIAL_BRIEF_FIELDS.angle}</span>
        <input
          className={inputClass}
          name="angle"
          required
          maxLength={500}
          placeholder="The one idea the advertorial should land"
        />
      </label>
      <div className="grid gap-4 md:grid-cols-3">
        <label className="grid gap-1 text-sm">
          <span>{ADVERTORIAL_BRIEF_FIELDS.offer}</span>
          <input className={inputClass} name="offer" maxLength={500} />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{ADVERTORIAL_BRIEF_FIELDS.structure}</span>
          <input className={inputClass} name="structure" maxLength={500} />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{ADVERTORIAL_BRIEF_FIELDS.targetWordCount}</span>
          <input
            className={inputClass}
            name="targetWordCount"
            type="number"
            min={50}
            max={10_000}
          />
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{ADVERTORIAL_BRIEF_FIELDS.supportingClaims}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="supportingClaims"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{ADVERTORIAL_BRIEF_FIELDS.restrictions}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="restrictions"
          />
        </label>
      </div>
    </div>
  );
}
