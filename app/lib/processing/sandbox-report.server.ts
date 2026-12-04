import * as Effect from "effect/Effect";

import {
  REQUIRED_DERIVATIVE_KINDS,
  sandboxProcessingReportSchema,
  type SandboxProcessingReport,
} from "~/schemas/asset-processing";

import { SandboxLifecycleError } from "./processing-errors.server";

/**
 * Turning the sandbox's one line of stdout into something typed.
 *
 * Its own module because it is a boundary, not a detail: everything upstream of
 * this function ran in a machine that had an untrusted file in it, and
 * everything downstream is this application's ordinary typed code. The report is
 * treated exactly like a request body — parsed against a shared Zod schema
 * (invariant 14), with no field taken on trust and no text from it carried into
 * the failure.
 *
 * A malformed report is an `invariant` failure rather than a transient one. It
 * cannot mean "try again": either the decoder script and this schema disagree,
 * which a retry reproduces exactly, or something other than the decoder wrote to
 * stdout, which is worse and wants a person.
 */
export const parseSandboxReport: (
  stdout: string,
  assetId: string,
) => Effect.Effect<SandboxProcessingReport, SandboxLifecycleError> = Effect.fn(
  "processing.parseSandboxReport",
)(function (stdout: string, assetId: string) {
  return Effect.suspend(
    (): Effect.Effect<SandboxProcessingReport, SandboxLifecycleError> => {
      const parsed = sandboxProcessingReportSchema.safeParse(readJson(stdout));
      if (!parsed.success) {
        return Effect.fail(reportFailure(assetId));
      }
      const report: SandboxProcessingReport = parsed.data;
      if (report.outcome === "rejected") {
        return Effect.succeed(report);
      }

      // A report that describes a different set of renditions than this
      // deployment asked for cannot be persisted: `assets_ready_checksum_check`
      // and the derivative table's uniqueness would both accept it, and the
      // Library UI would then be missing a thumbnail with nothing to explain
      // why.
      const kinds = new Set(report.derivatives.map((one) => one.kind));
      const complete: boolean =
        kinds.size === report.derivatives.length &&
        kinds.size === REQUIRED_DERIVATIVE_KINDS.length &&
        REQUIRED_DERIVATIVE_KINDS.every((kind) => kinds.has(kind));
      return complete
        ? Effect.succeed(report)
        : Effect.fail(reportFailure(assetId));
    },
  );
});

function reportFailure(assetId: string): SandboxLifecycleError {
  return new SandboxLifecycleError({
    classification: "invariant",
    operation: "read-report",
    assetId,
    message:
      "The processing sandbox did not report a result this pipeline understands.",
  });
}

/**
 * `JSON.parse` throws on anything that is not JSON, and the thrown message
 * quotes the input — which is the one thing that must not travel out of here.
 */
function readJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}
