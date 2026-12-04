import type { GenerationEvaluation } from "~/schemas/generation";

import type {
  AttemptTimelineProps,
  AttemptTimelineRow,
} from "./AttemptTimeline.types";

/**
 * The attempt-and-version lineage of one run: each bounded retry is a new
 * attempt whose output, when one exists, is an immutable version numbered by
 * the attempt. Evaluation findings are authored-safe summaries from the
 * gate — never provider text dumps.
 */
export function AttemptTimeline({ attempts }: AttemptTimelineProps) {
  if (attempts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No attempt has started yet.
      </p>
    );
  }
  return (
    <ol aria-label="Attempt lineage" className="grid gap-2">
      {attempts.map((attempt) => (
        <AttemptRow key={attempt.id} attempt={attempt} />
      ))}
    </ol>
  );
}

function AttemptRow({ attempt }: { readonly attempt: AttemptTimelineRow }) {
  return (
    <li className="rounded-md border border-border p-3 text-sm">
      <div className="flex justify-between">
        <span>
          Attempt {attempt.attemptNumber} · version {attempt.attemptNumber}
        </span>
        <span>{attempt.status}</span>
      </div>
      <p className="mt-2 text-muted-foreground">
        {attempt.candidateDirection.summary}
      </p>
      <AttemptEvaluation evaluation={attempt.evaluation} />
      {attempt.errorCode === null ? null : (
        <p className="mt-2 text-destructive">
          Failure classification: {attempt.errorCode}
        </p>
      )}
    </li>
  );
}

function AttemptEvaluation({
  evaluation,
}: {
  readonly evaluation: GenerationEvaluation | null;
}) {
  if (evaluation === null) return null;
  return (
    <div className="mt-2 grid gap-1">
      <p>
        Quality {Math.round(evaluation.qualityScore * 100)}% · brand{" "}
        {evaluation.brandSafetyPassed ? "passed" : "failed"} · claims{" "}
        {evaluation.claimsCompliancePassed ? "passed" : "failed"}
      </p>
      <FindingList
        label="Brand findings"
        findings={evaluation.brandSafetyFindings}
      />
      <FindingList
        label="Claims findings"
        findings={evaluation.claimsFindings}
      />
    </div>
  );
}

function FindingList({
  label,
  findings,
}: {
  readonly label: string;
  readonly findings: readonly string[];
}) {
  if (findings.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <ul className="list-disc pl-5 text-xs text-muted-foreground">
        {findings.map((finding) => (
          <li key={finding}>{finding}</li>
        ))}
      </ul>
    </div>
  );
}
