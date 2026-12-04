/**
 * Shared reporting for the storage spikes.
 *
 * A spike answers questions; it does not assert behaviour the way a test
 * does. So a probe carries the question it settles and what a failure would
 * mean for the decision, and the report prints both — a bare "fail" tells the
 * next reader nothing about whether the plan changes.
 *
 * `gating` marks the probes the Vercel Sandbox direction actually rests on.
 * Non-gating probes record useful facts; a gating failure is a decision.
 */

export type ProbeStatus = "pass" | "fail" | "skip";

export interface Probe {
  /** Stable identifier, used in output and when recording the result. */
  readonly id: string;
  /** The open question this probe settles, phrased as a question. */
  readonly question: string;
  /** True when the Sandbox direction depends on this probe passing. */
  readonly gating: boolean;
  /** What a failure means for the plan — not how to fix it. */
  readonly onFail: string;
}

export interface ProbeOutcome {
  readonly status: ProbeStatus;
  /** Observed evidence: a version string, a header value, an error message. */
  readonly detail: string;
}

export interface ProbeReport extends Probe, ProbeOutcome {
  readonly durationMs: number;
}

export interface ProbeSummary {
  readonly pass: number;
  readonly fail: number;
  readonly skip: number;
  /** Reports that both matter to the decision and did not pass. */
  readonly gatingFailures: readonly ProbeReport[];
}

export function summarizeProbes(reports: readonly ProbeReport[]): ProbeSummary {
  return {
    pass: reports.filter((report) => report.status === "pass").length,
    fail: reports.filter((report) => report.status === "fail").length,
    skip: reports.filter((report) => report.status === "skip").length,
    gatingFailures: reports.filter(
      (report) => report.gating && report.status === "fail",
    ),
  };
}

const STATUS_LABEL: Record<ProbeStatus, string> = {
  pass: "PASS",
  fail: "FAIL",
  skip: "SKIP",
};

export function formatProbeReport(reports: readonly ProbeReport[]): string {
  if (reports.length === 0) {
    return "No probes ran.";
  }

  const lines: string[] = [];

  for (const report of reports) {
    const gate = report.gating ? " [gating]" : "";
    lines.push(
      `${STATUS_LABEL[report.status]}${gate}  ${report.id} (${report.durationMs}ms)`,
    );
    lines.push(`      Q: ${report.question}`);
    lines.push(`      ${report.detail}`);
    if (report.status === "fail") {
      lines.push(`      Consequence: ${report.onFail}`);
    }
    lines.push("");
  }

  const summary = summarizeProbes(reports);
  lines.push(
    `${summary.pass} passed, ${summary.fail} failed, ${summary.skip} skipped.`,
  );

  if (summary.gatingFailures.length > 0) {
    lines.push("");
    lines.push(
      "A gating probe failed. The Sandbox direction needs revisiting:",
    );
    for (const failure of summary.gatingFailures) {
      lines.push(`  - ${failure.id}: ${failure.onFail}`);
    }
  }

  return lines.join("\n");
}

/**
 * Non-zero only when a gating probe failed. A skipped probe is not a failure:
 * the dry run skips every live probe by design, and that run is expected to
 * exit clean.
 */
export function exitCodeFor(reports: readonly ProbeReport[]): number {
  return summarizeProbes(reports).gatingFailures.length > 0 ? 1 : 0;
}

/** Run one probe, timing it and turning a thrown error into a failure. */
export async function runProbe(
  probe: Probe,
  execute: () => Promise<ProbeOutcome>,
  now: () => number = () => Date.now(),
): Promise<ProbeReport> {
  const started = now();
  try {
    const outcome = await execute();
    return { ...probe, ...outcome, durationMs: now() - started };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ...probe,
      status: "fail",
      detail,
      durationMs: now() - started,
    };
  }
}
