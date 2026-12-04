import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { describe, expect, it } from "vitest";

import { parseSandboxReport } from "./sandbox-report.server";
import { SandboxLifecycleError } from "./processing-errors.server";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";

function rendition(kind: string, seed: string): Record<string, unknown> {
  return {
    kind,
    pixelWidth: 800,
    pixelHeight: 600,
    sizeInBytes: 4_096,
    checksumSha256: seed.repeat(64).slice(0, 64),
  };
}

function processed(
  derivatives: ReadonlyArray<Record<string, unknown>>,
): string {
  return JSON.stringify({
    outcome: "processed",
    format: "jpeg",
    checksumSha256: "c".repeat(64),
    pixelWidth: 1600,
    pixelHeight: 1200,
    sizeInBytes: 123_456,
    derivatives,
  });
}

async function parse(
  stdout: string,
): Promise<Exit.Exit<unknown, SandboxLifecycleError>> {
  return Effect.runPromiseExit(parseSandboxReport(stdout, ASSET_ID));
}

describe("reading the sandbox's report", () => {
  it("accepts a complete processed report", async () => {
    const exit = await parse(
      processed([rendition("preview", "a"), rendition("thumbnail", "b")]),
    );

    expect(Exit.isSuccess(exit)).toBe(true);
  });

  it("accepts an enumerated rejection carrying what it received", async () => {
    const rejection = {
      outcome: "rejected",
      failure: "decode",
      checksumSha256: "e".repeat(64),
      sizeInBytes: 512,
    };

    const exit = await parse(JSON.stringify(rejection));

    expect(exit).toStrictEqual(Exit.succeed(rejection));
  });

  it("refuses output that is not JSON at all", async () => {
    const exit = await parse("Segmentation fault (core dumped)");

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("refuses a report missing a rendition this deployment asked for", async () => {
    const exit = await parse(processed([rendition("preview", "a")]));

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("refuses a format outside the set this pipeline recognizes", async () => {
    // libvips can load more formats than the upload allowlist admits (JP2 is
    // the realistic one in sharp's prebuilt build). A file renamed so the
    // browser declared an allowlisted type would decode into one of those. This
    // pins what happens then: the report is refused, so the asset is parked for
    // an operator rather than rejected with a reason its uploader can read —
    // recorded as a follow-up on the Phase 2 plan (DISC-15).
    const report: string = processed([
      rendition("preview", "a"),
      rendition("thumbnail", "b"),
    ]).replace('"jpeg"', '"jp2"');
    expect(report).toContain('"jp2"');

    const error = await Effect.runPromise(
      parseSandboxReport(report, ASSET_ID).pipe(Effect.flip),
    );

    expect(error.classification).toBe("invariant");
    expect(error.operation).toBe("read-report");
  });

  it("refuses a report that names one rendition twice", async () => {
    const exit = await parse(
      processed([rendition("preview", "a"), rendition("preview", "b")]),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });

  it("treats a malformed report as an invariant breach, not something to retry", async () => {
    const error = await Effect.runPromise(
      parseSandboxReport("{}", ASSET_ID).pipe(Effect.flip),
    );

    expect(error.classification).toBe("invariant");
    expect(error.operation).toBe("read-report");
    expect(error.assetId).toBe(ASSET_ID);
  });

  it("never carries the sandbox's output into the failure it raises", async () => {
    const hostile: string = JSON.stringify({
      outcome: "rejected",
      failure: "DATABASE_URL=postgres://someone:secret@host/db",
      checksumSha256: "e".repeat(64),
      sizeInBytes: 512,
    });

    const error = await Effect.runPromise(
      parseSandboxReport(hostile, ASSET_ID).pipe(Effect.flip),
    );

    expect(error.message).not.toContain("DATABASE_URL");
    expect(error.message).not.toContain("postgres://");
    expect(JSON.stringify(error)).not.toContain("secret@host");
  });
});
