import { describe, expect, it } from "vitest";

import {
  exitCodeFor,
  formatProbeReport,
  runProbe,
  summarizeProbes,
  type Probe,
  type ProbeReport,
} from "./probe-runner";

function report(overrides: Partial<ProbeReport> = {}): ProbeReport {
  return {
    id: "probe",
    question: "Does it work?",
    gating: false,
    onFail: "Nothing changes.",
    status: "pass",
    detail: "observed something",
    durationMs: 1,
    ...overrides,
  };
}

describe("summarizeProbes", () => {
  it("counts each status", () => {
    const summary = summarizeProbes([
      report({ status: "pass" }),
      report({ status: "fail" }),
      report({ status: "fail" }),
      report({ status: "skip" }),
    ]);

    expect(summary).toMatchObject({ pass: 1, fail: 2, skip: 1 });
  });

  it("counts a failure as gating only when the probe was marked gating", () => {
    const summary = summarizeProbes([
      report({ id: "gating-fail", gating: true, status: "fail" }),
      report({ id: "plain-fail", gating: false, status: "fail" }),
    ]);

    expect(summary.gatingFailures.map((entry) => entry.id)).toEqual([
      "gating-fail",
    ]);
  });

  it("does not treat a skipped gating probe as a failure, which is what the dry run produces", () => {
    const summary = summarizeProbes([report({ gating: true, status: "skip" })]);

    expect(summary.gatingFailures).toHaveLength(0);
  });
});

describe("exitCodeFor", () => {
  it("exits clean when every gating probe passed", () => {
    expect(exitCodeFor([report({ gating: true, status: "pass" })])).toBe(0);
  });

  it("exits clean for a dry run, where every probe is skipped", () => {
    expect(exitCodeFor([report({ gating: true, status: "skip" })])).toBe(0);
  });

  it("exits non-zero when a gating probe failed", () => {
    expect(exitCodeFor([report({ gating: true, status: "fail" })])).toBe(1);
  });

  it("ignores a non-gating failure, which records a fact rather than a decision", () => {
    expect(exitCodeFor([report({ gating: false, status: "fail" })])).toBe(0);
  });
});

describe("formatProbeReport", () => {
  it("reports the consequence only for failures, since that is what changes the plan", () => {
    const output = formatProbeReport([
      report({ id: "ok", status: "pass", onFail: "unused consequence" }),
      report({ id: "broken", status: "fail", onFail: "the plan changes" }),
    ]);

    expect(output).toContain("the plan changes");
    expect(output).not.toContain("unused consequence");
  });

  it("names every gating failure in the closing summary", () => {
    const output = formatProbeReport([
      report({ id: "sharp-loads", gating: true, status: "fail" }),
    ]);

    expect(output).toContain("needs revisiting");
    expect(output).toContain("sharp-loads");
  });

  it("says so when nothing ran", () => {
    expect(formatProbeReport([])).toBe("No probes ran.");
  });
});

describe("runProbe", () => {
  const probe: Probe = {
    id: "example",
    question: "Does it work?",
    gating: true,
    onFail: "Reconsider.",
  };

  it("times the probe with the injected clock", async () => {
    const clock = [100, 175];
    let index = 0;
    const result = await runProbe(
      probe,
      () => Promise.resolve({ status: "pass", detail: "fine" }),
      () => {
        const value = clock[index] ?? 0;
        index += 1;
        return value;
      },
    );

    expect(result.durationMs).toBe(75);
    expect(result.status).toBe("pass");
  });

  it("turns a thrown error into a failure carrying its message", async () => {
    const result = await runProbe(probe, () => {
      throw new Error("Unsupported CPU");
    });

    expect(result.status).toBe("fail");
    expect(result.detail).toBe("Unsupported CPU");
  });

  it("stringifies a non-Error throw rather than losing it", async () => {
    const result = await runProbe(probe, () => {
      throw "boom";
    });

    expect(result.detail).toBe("boom");
  });
});
