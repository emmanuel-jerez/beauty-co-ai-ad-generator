import React from "react";
import { useFetcher } from "react-router";

import { SafeAssetPreview } from "~/components/SafeAssetPreview/SafeAssetPreview";
import { formatByteSize } from "~/lib/format/byte-size";
import { formatUtcDateTime } from "~/lib/format/utc-date-time";
import type { LibraryActionData } from "~/routes/library.types";

import type { ApprovedReferenceView } from "../ApprovedReferenceList.types";
import { ReferenceGovernanceForm } from "./ReferenceGovernanceForm";

export interface ApprovedReferenceCardProps {
  readonly reference: ApprovedReferenceView;
  readonly canGovern: boolean;
  readonly replacementOptions: readonly ApprovedReferenceView[];
}

export function ApprovedReferenceCard({
  reference,
  canGovern,
  replacementOptions,
}: ApprovedReferenceCardProps): React.ReactElement {
  const fetcher = useFetcher<LibraryActionData>();
  const isSubmitting = fetcher.state !== "idle";
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <SafeAssetPreview
        preview={reference.preview}
        status="ready"
        filename={reference.filename}
      />
      <div className="flex items-start justify-between gap-2">
        <h3
          title={reference.filename}
          className="truncate text-sm font-medium text-foreground"
        >
          {reference.filename}
        </h3>
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          Approved
        </span>
      </div>
      <dl className="flex flex-col gap-1 text-xs text-muted-foreground">
        <div className="flex justify-between gap-2">
          <dt>Owner</dt>
          <dd className="truncate" title={reference.owner.email}>
            {reference.owner.displayName ?? reference.owner.email}
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Approved</dt>
          <dd>
            <time dateTime={reference.approvedAt}>
              {formatUtcDateTime(reference.approvedAt)}
            </time>
          </dd>
        </div>
        <ReferenceSizeRow sizeInBytes={reference.sizeInBytes} />
      </dl>
      <div className="mt-auto flex flex-col gap-2 border-t border-border pt-3">
        <ImageRepresentationStatus status={reference.aiReadiness} />
        {reference.aiReadiness === "failed" && canGovern ? (
          <fetcher.Form method="post">
            <input
              type="hidden"
              name="action"
              value="retry-image-representation"
            />
            <input type="hidden" name="assetId" value={reference.id} />
            <button
              type="submit"
              disabled={isSubmitting}
              className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? "Requeuing…" : "Retry AI enrichment"}
            </button>
          </fetcher.Form>
        ) : null}
        <RetryFeedback data={fetcher.data} />
        <ReferenceGovernanceForm
          isVisible={canGovern}
          reference={reference}
          replacementOptions={replacementOptions}
        />
      </div>
    </li>
  );
}

function ImageRepresentationStatus({
  status,
}: {
  readonly status: ApprovedReferenceView["aiReadiness"];
}): React.ReactElement {
  const copy = {
    pending: "AI enrichment pending",
    ready: "AI enrichment ready",
    failed: "AI enrichment failed",
  } as const;
  return (
    <p className="text-xs text-muted-foreground" role="status">
      {copy[status]}
    </p>
  );
}

function RetryFeedback({
  data,
}: {
  readonly data: LibraryActionData | undefined;
}): React.ReactElement | null {
  if (data === undefined || data.success) return null;
  return (
    <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
      {data.error}
    </p>
  );
}

interface ReferenceSizeRowProps {
  readonly sizeInBytes: number | null;
}

function ReferenceSizeRow({
  sizeInBytes,
}: ReferenceSizeRowProps): React.ReactElement | null {
  if (sizeInBytes === null) return null;
  return (
    <div className="flex justify-between gap-2">
      <dt>Size</dt>
      <dd>{formatByteSize(sizeInBytes)}</dd>
    </div>
  );
}
