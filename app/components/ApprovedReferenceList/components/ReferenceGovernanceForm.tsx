import React from "react";
import { useFetcher } from "react-router";

import { formatUtcDateTime } from "~/lib/format/utc-date-time";
import type { LibraryActionData } from "~/routes/library.types";
import { ASSET_GOVERNANCE_REASON_MAX_LENGTH } from "~/schemas/asset";

import type { ApprovedReferenceView } from "../ApprovedReferenceList.types";

type GovernanceAction = "remove-reference" | "supersede-reference";

interface ReferenceGovernanceFormProps {
  readonly isVisible: boolean;
  readonly reference: ApprovedReferenceView;
  readonly replacementOptions: readonly ApprovedReferenceView[];
}

/** Explicit reviewer/admin controls for terminal Library eligibility changes. */
export function ReferenceGovernanceForm({
  isVisible,
  reference,
  replacementOptions,
}: ReferenceGovernanceFormProps): React.ReactElement | null {
  const fetcher = useFetcher<LibraryActionData>();
  const [action, setAction] =
    React.useState<GovernanceAction>("remove-reference");
  if (!isVisible) return null;

  const isSubmitting: boolean = fetcher.state !== "idle";
  const needsReplacement: boolean = action === "supersede-reference";
  const hasReplacement: boolean = replacementOptions.length > 0;
  const handleActionChange = (
    event: React.ChangeEvent<HTMLSelectElement>,
  ): void => {
    const value: string = event.currentTarget.value;
    if (value === "remove-reference" || value === "supersede-reference") {
      setAction(value);
    }
  };

  return (
    <details className="border-t border-border pt-2">
      <summary className="cursor-pointer text-xs font-medium text-foreground">
        Manage reference
      </summary>
      <fetcher.Form method="post" className="mt-3 flex flex-col gap-3">
        <input type="hidden" name="assetId" value={reference.id} />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Library action
          <select
            name="action"
            value={action}
            onChange={handleActionChange}
            disabled={isSubmitting}
            className="cursor-pointer rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground disabled:cursor-not-allowed"
          >
            <option value="remove-reference">Remove from Library</option>
            <option value="supersede-reference">
              Supersede with another reference
            </option>
          </select>
        </label>
        <ReplacementField
          isVisible={needsReplacement}
          options={replacementOptions}
          disabled={isSubmitting}
        />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Reason
          <textarea
            name="reason"
            required
            maxLength={ASSET_GOVERNANCE_REASON_MAX_LENGTH}
            disabled={isSubmitting}
            rows={3}
            placeholder="Why should this reference stop being current?"
            className="resize-y rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          This removes the reference from current use while retaining its bytes,
          approval history, and audit trail.
        </p>
        <button
          type="submit"
          disabled={isSubmitting || (needsReplacement && !hasReplacement)}
          className="cursor-pointer rounded-md border border-destructive/40 px-3 py-2 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting
            ? "Saving…"
            : needsReplacement
              ? "Supersede reference"
              : "Remove reference"}
        </button>
        <GovernanceFeedback data={fetcher.data} />
      </fetcher.Form>
    </details>
  );
}

interface ReplacementFieldProps {
  readonly isVisible: boolean;
  readonly options: readonly ApprovedReferenceView[];
  readonly disabled: boolean;
}

function ReplacementField({
  isVisible,
  options,
  disabled,
}: ReplacementFieldProps): React.ReactElement | null {
  if (!isVisible) return null;

  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      Current replacement
      <select
        name="replacementAssetId"
        required
        disabled={disabled || options.length === 0}
        defaultValue=""
        className="cursor-pointer rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground disabled:cursor-not-allowed"
      >
        <option value="" disabled>
          {options.length === 0
            ? "No other approved reference is available"
            : "Choose an approved reference"}
        </option>
        {options.map((option: ApprovedReferenceView) => (
          <option key={option.id} value={option.id}>
            {replacementOptionLabel(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

function replacementOptionLabel(option: ApprovedReferenceView): string {
  const owner: string = option.owner.displayName ?? option.owner.email;
  return `${option.filename} — ${owner} — approved ${formatUtcDateTime(option.approvedAt)} — ${option.id}`;
}

function GovernanceFeedback({
  data,
}: {
  readonly data: LibraryActionData | undefined;
}): React.ReactElement | null {
  if (data === undefined || data.success) return null;
  return (
    <p
      role="status"
      className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
    >
      {data.error}
    </p>
  );
}
