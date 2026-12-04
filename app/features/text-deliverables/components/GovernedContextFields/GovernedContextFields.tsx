import { GOVERNED_CONTEXT_FIELDS } from "./GovernedContextFields.fields";
import type {
  GovernedContextFieldsProps,
  GovernedContextRow,
} from "./GovernedContextFields.types";

const inputClass =
  "rounded-md border border-border bg-background px-3 py-2 text-sm";

/**
 * The governed-record references every deliverable request names: an active
 * product, audience, and funnel. Options come from the loader's database
 * read; the commit boundary re-verifies each is still active (invariant 6).
 */
export function GovernedContextFields({
  products,
  audiences,
  funnels,
}: GovernedContextFieldsProps) {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <GovernedSelect
        name="productId"
        label={GOVERNED_CONTEXT_FIELDS.productId}
        rows={products}
      />
      <GovernedSelect
        name="audienceId"
        label={GOVERNED_CONTEXT_FIELDS.audienceId}
        rows={audiences}
      />
      <GovernedSelect
        name="funnelId"
        label={GOVERNED_CONTEXT_FIELDS.funnelId}
        rows={funnels}
      />
    </div>
  );
}

function GovernedSelect({
  name,
  label,
  rows,
}: {
  readonly name: string;
  readonly label: string;
  readonly rows: readonly GovernedContextRow[];
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <select
        className={inputClass}
        name={name}
        required
        disabled={rows.length === 0}
      >
        {rows.length === 0 ? (
          <option value="">No active {label.toLowerCase()} options</option>
        ) : (
          rows.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))
        )}
      </select>
    </label>
  );
}
