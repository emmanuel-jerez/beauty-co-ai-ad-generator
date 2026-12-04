import React from "react";

import {
  generationSourcePurposeSchema,
  GENERATION_SOURCE_PURPOSES,
  type GenerationSourcePurpose,
} from "~/schemas/generation";

import { sourcePurposeLabel } from "../source-copy";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * One source a person may add: its name, an optional state or match detail,
 * the purpose it will carry, and an Add control named after the source so
 * every row's controls stay distinguishable by keyboard and screen reader.
 */
export function SourceOptionRow({
  name,
  detail,
  defaultPurpose,
  disabled = false,
  onAdd,
}: {
  readonly name: string;
  readonly detail?: string | undefined;
  readonly defaultPurpose: GenerationSourcePurpose;
  readonly disabled?: boolean;
  readonly onAdd: (purpose: GenerationSourcePurpose) => void;
}) {
  const [purpose, setPurpose] =
    React.useState<GenerationSourcePurpose>(defaultPurpose);
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 truncate" title={name}>
        {name}
      </span>
      <SourceOptionDetail detail={detail} />
      <select
        className={inputClass}
        aria-label={`Purpose for ${name}`}
        value={purpose}
        onChange={(event) =>
          setPurpose(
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
      <button
        type="button"
        disabled={disabled}
        aria-label={`Add ${name}`}
        className="cursor-pointer rounded-md border border-border px-3 py-1.5 font-medium disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => onAdd(purpose)}
      >
        Add
      </button>
    </li>
  );
}

function SourceOptionDetail({
  detail,
}: {
  readonly detail: string | undefined;
}) {
  if (detail === undefined) return null;
  return <span className="text-xs text-muted-foreground">{detail}</span>;
}
