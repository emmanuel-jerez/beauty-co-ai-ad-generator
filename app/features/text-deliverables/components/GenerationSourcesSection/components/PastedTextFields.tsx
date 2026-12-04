import clsx from "clsx";

import {
  generationSourcePurposeSchema,
  GENERATION_PASTED_TEXT_MAX_LENGTH,
  GENERATION_SOURCE_PURPOSES,
  type GenerationSourcePurpose,
} from "~/schemas/generation";

import { sourcePurposeLabel } from "../source-copy";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * Bounded pasted reference text and the purpose it carries. Browser state
 * only: the text joins the hidden `sources` field when non-blank and the
 * server validates it against the shared ceiling at commit.
 */
export function PastedTextFields({
  text,
  purpose,
  onTextChange,
  onPurposeChange,
}: {
  readonly text: string;
  readonly purpose: GenerationSourcePurpose;
  readonly onTextChange: (text: string) => void;
  readonly onPurposeChange: (purpose: GenerationSourcePurpose) => void;
}) {
  return (
    <div className="grid gap-3">
      <label className="grid gap-1 text-sm">
        <span>Pasted reference text (optional)</span>
        <textarea
          className={clsx(inputClass, "min-h-28")}
          maxLength={GENERATION_PASTED_TEXT_MAX_LENGTH}
          value={text}
          onChange={(event) => onTextChange(event.currentTarget.value)}
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span>Pasted text purpose</span>
        <select
          className={inputClass}
          value={purpose}
          onChange={(event) =>
            onPurposeChange(
              generationSourcePurposeSchema.parse(event.currentTarget.value),
            )
          }
        >
          {GENERATION_SOURCE_PURPOSES.map((one) => (
            <option key={one} value={one}>
              {sourcePurposeLabel(one)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
