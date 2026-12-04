import clsx from "clsx";
import React from "react";

import { GENERATION_OUTPUT_MODES } from "~/schemas/generation";

import { AD_OUTPUT_MODE_LABELS } from "../../ad-output-items";
import { PlacementsField } from "../PlacementsField/PlacementsField";
import { AD_BRIEF_FIELDS } from "./AdBriefFields.fields";
import type { AdBriefFieldsProps } from "./AdBriefFields.types";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The structured TOF/BOF campaign context (product brief §7.2). Values are
 * uncontrolled except the placement rows, which the browser assembles into one
 * hidden JSON field: the route action reads everything from the submitted form
 * and validates through the shared brief contract, so a refresh or a failed
 * submit never loses the browser's own field state. The quantity field is
 * bounded by the active policy's ceiling; the commit boundary enforces the
 * same ceiling server-side.
 */
export function AdBriefFields({ quantityCeiling }: AdBriefFieldsProps) {
  const quantityHintId = React.useId();
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.outputMode}</span>
          <select
            className={inputClass}
            name="outputMode"
            required
            defaultValue="image_and_copy"
          >
            {GENERATION_OUTPUT_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {AD_OUTPUT_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-1 text-sm">
          <label className="grid gap-1">
            <span>{AD_BRIEF_FIELDS.quantity}</span>
            <input
              className={inputClass}
              name="quantity"
              type="number"
              required
              min={1}
              max={quantityCeiling}
              defaultValue={1}
              aria-describedby={quantityHintId}
            />
          </label>
          <p id={quantityHintId} className="text-xs text-muted-foreground">
            Up to {String(quantityCeiling)} items per run.
          </p>
        </div>
      </div>
      <PlacementsField />
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.styleDirection}</span>
          <textarea
            className={clsx(inputClass, "min-h-20")}
            name="styleDirection"
            maxLength={2_000}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.layoutDirection}</span>
          <textarea
            className={clsx(inputClass, "min-h-20")}
            name="layoutDirection"
            maxLength={2_000}
          />
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.offer}</span>
          <input className={inputClass} name="offer" maxLength={500} />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.callToAction}</span>
          <input
            className={inputClass}
            name="callToAction"
            required
            maxLength={500}
          />
        </label>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.requiredBadges}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="requiredBadges"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.requiredClaims}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="requiredClaims"
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span>{AD_BRIEF_FIELDS.prohibitedClaims}</span>
          <textarea
            className={clsx(inputClass, "min-h-24")}
            name="prohibitedClaims"
          />
        </label>
      </div>
      <label className="grid gap-1 text-sm">
        <span>{AD_BRIEF_FIELDS.textOverlayRequirements}</span>
        <textarea
          className={clsx(inputClass, "min-h-20")}
          name="textOverlayRequirements"
          maxLength={2_000}
        />
      </label>
    </div>
  );
}
