import React from "react";
import { useFetcher } from "react-router";

import { SafeAssetPreview } from "~/components/SafeAssetPreview/SafeAssetPreview";
import { formatByteSize } from "~/lib/format/byte-size";
import { formatUtcDateTime } from "~/lib/format/utc-date-time";
import type { LibraryActionData } from "~/routes/library.types";

import type { LibraryReviewCandidateView } from "../LibraryReviewQueue.types";

export interface ReviewCandidateCardProps {
  readonly candidate: LibraryReviewCandidateView;
}

export function ReviewCandidateCard({
  candidate,
}: ReviewCandidateCardProps): React.ReactElement {
  const fetcher = useFetcher<LibraryActionData>();
  const isSubmitting: boolean = fetcher.state !== "idle";

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <SafeAssetPreview
        preview={candidate.preview}
        status="ready"
        filename={candidate.filename}
      />
      <h3
        title={candidate.filename}
        className="truncate text-sm font-medium text-foreground"
      >
        {candidate.filename}
      </h3>
      <dl className="flex flex-col gap-1 text-xs text-muted-foreground">
        <div className="flex justify-between gap-2">
          <dt>Uploaded by</dt>
          <dd className="truncate" title={candidate.owner.email}>
            {candidate.owner.displayName ?? candidate.owner.email}
          </dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt>Uploaded</dt>
          <dd>
            <time dateTime={candidate.uploadedAt}>
              {formatUtcDateTime(candidate.uploadedAt)}
            </time>
          </dd>
        </div>
        <CandidateSizeRow sizeInBytes={candidate.sizeInBytes} />
      </dl>
      <fetcher.Form method="post" className="mt-auto grid grid-cols-2 gap-2">
        <input type="hidden" name="assetId" value={candidate.id} />
        <button
          type="submit"
          name="decision"
          value="reject"
          disabled={isSubmitting}
          className="cursor-pointer rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          Decline
        </button>
        <button
          type="submit"
          name="decision"
          value="approve"
          disabled={isSubmitting}
          className="cursor-pointer rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Saving…" : "Approve"}
        </button>
      </fetcher.Form>
      <ReviewFeedback data={fetcher.data} />
    </li>
  );
}

interface CandidateSizeRowProps {
  readonly sizeInBytes: number | null;
}

function CandidateSizeRow({
  sizeInBytes,
}: CandidateSizeRowProps): React.ReactElement | null {
  if (sizeInBytes === null) return null;
  return (
    <div className="flex justify-between gap-2">
      <dt>Size</dt>
      <dd>{formatByteSize(sizeInBytes)}</dd>
    </div>
  );
}

interface ReviewFeedbackProps {
  readonly data: LibraryActionData | undefined;
}

function ReviewFeedback({
  data,
}: ReviewFeedbackProps): React.ReactElement | null {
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
