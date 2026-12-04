import clsx from "clsx";

import { DeadlineField } from "./components/DeadlineField";
import { CREATOR_BRIEF_FIELDS } from "./CreatorBriefFields.fields";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The structured creator-brief campaign context (product brief §7.3). Values
 * are uncontrolled: the route action reads them from the submitted form and
 * validates through the shared brief contract. The deadline is a real
 * datetime field because it is workflow metadata, never prompt-only prose;
 * `DeadlineField` converts it to an instant in the browser.
 */
export function CreatorBriefFields() {
  return (
    <div className="grid gap-4">
      <label className="grid gap-1 text-sm">
        <span>{CREATOR_BRIEF_FIELDS.angle}</span>
        <input
          className={inputClass}
          name="angle"
          required
          maxLength={500}
          placeholder="The one idea the creator should get across"
        />
      </label>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{CREATOR_BRIEF_FIELDS.platform}</span>
          <input
            className={inputClass}
            name="platform"
            required
            maxLength={100}
            placeholder="Instagram, TikTok, YouTube…"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{CREATOR_BRIEF_FIELDS.deliverableFormat}</span>
          <input
            className={inputClass}
            name="deliverableFormat"
            required
            maxLength={200}
            placeholder="Vertical video, carousel, story…"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{CREATOR_BRIEF_FIELDS.targetDurationSeconds}</span>
          <input
            className={inputClass}
            name="targetDurationSeconds"
            type="number"
            required
            min={5}
            max={3_600}
          />
        </label>
        <DeadlineField />
      </div>
      <label className="grid gap-1 text-sm">
        <span>{CREATOR_BRIEF_FIELDS.talkingPoints}</span>
        <textarea
          className={clsx(inputClass, "min-h-24")}
          name="talkingPoints"
          required
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span>{CREATOR_BRIEF_FIELDS.requiredShots}</span>
        <textarea
          className={clsx(inputClass, "min-h-24")}
          name="requiredShots"
        />
      </label>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{CREATOR_BRIEF_FIELDS.requiredClaims}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="requiredClaims"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{CREATOR_BRIEF_FIELDS.prohibitedClaims}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="prohibitedClaims"
          />
        </label>
      </div>
      <label className="grid gap-1 text-sm">
        <span>{CREATOR_BRIEF_FIELDS.callToAction}</span>
        <input
          className={inputClass}
          name="callToAction"
          required
          maxLength={500}
        />
      </label>
    </div>
  );
}
