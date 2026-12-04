import clsx from "clsx";
import React from "react";
import { Link } from "react-router";

import { formatUtcDateTime } from "~/lib/format/utc-date-time";

import type {
  RecentGenerationRun,
  RecentGenerationRunsProps,
} from "./RecentGenerationRuns.types";
import { runStatusLabel } from "./run-status-copy";

/**
 * This deliverable's recent runs, beside the request sequence rather than
 * inside it: discoverable from the first desktop viewport without competing
 * with the brief's primary action. Every row deep-links to the run's own
 * page; the Workflow Center stays the complete cross-deliverable view.
 */
export function RecentGenerationRuns({
  lowerLabel,
  rows,
  runPathFor,
}: RecentGenerationRunsProps) {
  const headingId = React.useId();
  return (
    <aside
      aria-labelledby={headingId}
      className="grid content-start gap-3 lg:border-l lg:border-border lg:pl-8"
    >
      <h2 id={headingId} className="text-lg font-semibold">
        Recent {lowerLabel} runs
      </h2>
      <RecentRunList
        lowerLabel={lowerLabel}
        rows={rows}
        runPathFor={runPathFor}
      />
      <Link
        to="/workflows"
        className="w-fit cursor-pointer text-sm underline underline-offset-4"
      >
        Open the Workflow Center
      </Link>
    </aside>
  );
}

function RecentRunList({
  lowerLabel,
  rows,
  runPathFor,
}: RecentGenerationRunsProps) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No {lowerLabel} runs yet. Your first run will appear here.
      </p>
    );
  }
  return (
    <ul className="grid gap-2">
      {rows.map((row) => (
        <RecentRunRow key={row.id} row={row} to={runPathFor(row.id)} />
      ))}
    </ul>
  );
}

function RecentRunRow({
  row,
  to,
}: {
  readonly row: RecentGenerationRun;
  readonly to: string;
}) {
  const startedAt = row.createdAt.toISOString();
  const unsuccessful = row.status === "failed" || row.status === "cancelled";
  return (
    <li>
      <Link
        to={to}
        className="grid gap-0.5 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
      >
        <span className="flex items-baseline justify-between gap-2">
          <span className="font-medium">Run {row.id.slice(0, 8)}</span>
          <span
            className={clsx("text-xs font-medium", {
              "text-destructive": unsuccessful,
              "text-muted-foreground": !unsuccessful,
            })}
          >
            {runStatusLabel(row.status)}
          </span>
        </span>
        <time dateTime={startedAt} className="text-xs text-muted-foreground">
          Started {formatUtcDateTime(startedAt)}
        </time>
      </Link>
    </li>
  );
}
