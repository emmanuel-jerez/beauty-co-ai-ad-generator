import type { WorkflowCenterRow } from "~/features/workflows/workflow-center-policy";
import { formatUtcDateTime } from "~/lib/format/utc-date-time";

/**
 * Durable progress in numbers: how many bounded attempts ran and how many
 * cleared every gate, how many immutable versions exist, how many exact
 * sources the run was allowed to read, and when its temporary output expires.
 * Rejected attempts are counted rather than hidden — they are the avoidance
 * context later attempts received.
 */
export function WorkflowProgressFacts({
  row,
}: {
  readonly row: WorkflowCenterRow;
}) {
  return (
    <dl className="grid gap-2 sm:grid-cols-2 md:grid-cols-4">
      <Fact
        label="Created"
        value={formatUtcDateTime(row.createdAt.toISOString())}
      />
      <Fact
        label="Finished"
        value={
          row.terminalAt === null
            ? undefined
            : formatUtcDateTime(row.terminalAt.toISOString())
        }
      />
      <Fact
        label="Attempts"
        value={`${String(row.attemptCount)} · ${String(row.acceptedAttemptCount)} accepted`}
      />
      <Fact
        label="Latest attempt"
        value={row.latestAttemptStatus ?? undefined}
      />
      <Fact label="Versions" value={String(row.versionCount)} />
      <Fact label="Sources" value={String(row.sourceCount)} />
      <Fact
        label="Temporary until"
        value={
          row.temporaryUntil === null
            ? undefined
            : formatUtcDateTime(row.temporaryUntil.toISOString())
        }
      />
    </dl>
  );
}

function Fact({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | undefined;
}) {
  if (value === undefined) return null;
  return (
    <div className="rounded-md border border-border p-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
