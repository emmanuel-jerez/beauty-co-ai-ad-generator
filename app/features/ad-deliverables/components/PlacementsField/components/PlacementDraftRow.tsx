import type { PlacementDraftRowProps } from "../PlacementsField.types";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * One placement row. Its inputs carry no `name` — the whole list travels as
 * one hidden JSON field — so each declares which submitted path it stands in
 * for (`data-field-for`), and the first row's name also answers for the list
 * itself, so a refused placement lands on the exact input a person can fix.
 */
export function PlacementDraftRow({
  position,
  draft,
  removable,
  onChange,
  onRemove,
}: PlacementDraftRowProps) {
  const index = position - 1;
  const fieldFor = (field: string): string =>
    field === "name" && index === 0
      ? `placements.0.name placements`
      : `placements.${String(index)}.${field}`;
  return (
    <li className="grid gap-2 rounded-md border border-border p-3 md:grid-cols-[2fr_1fr_1fr_1fr_auto] md:items-end">
      <label className="grid gap-1 text-sm">
        <span>Placement {position} name</span>
        <input
          className={inputClass}
          data-field-for={fieldFor("name")}
          value={draft.name}
          maxLength={200}
          placeholder="Meta feed"
          onChange={(event) =>
            onChange({ ...draft, name: event.currentTarget.value })
          }
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span>Placement {position} width</span>
        <input
          className={inputClass}
          data-field-for={fieldFor("pixelWidth")}
          type="number"
          min={1}
          max={10_000}
          value={draft.pixelWidth}
          onChange={(event) =>
            onChange({ ...draft, pixelWidth: event.currentTarget.value })
          }
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span>Placement {position} height</span>
        <input
          className={inputClass}
          data-field-for={fieldFor("pixelHeight")}
          type="number"
          min={1}
          max={10_000}
          value={draft.pixelHeight}
          onChange={(event) =>
            onChange({ ...draft, pixelHeight: event.currentTarget.value })
          }
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span>Placement {position} aspect ratio</span>
        <input
          className={inputClass}
          data-field-for={fieldFor("aspectRatio")}
          value={draft.aspectRatio}
          placeholder="4:5"
          onChange={(event) =>
            onChange({ ...draft, aspectRatio: event.currentTarget.value })
          }
        />
      </label>
      <button
        type="button"
        disabled={!removable}
        className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        onClick={onRemove}
      >
        Remove placement {position}
      </button>
    </li>
  );
}
