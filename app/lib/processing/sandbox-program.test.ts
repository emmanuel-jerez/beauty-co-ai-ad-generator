import { Script } from "node:vm";

import { describe, expect, it } from "vitest";

import { sandboxFailureCodeSchema } from "~/schemas/asset-processing";

import {
  DERIVATIVE_SPECS,
  SANDBOX_INPUT_PATH,
  SANDBOX_OUTPUT_DIR,
  SHARP_MAX_INPUT_PIXELS,
  sandboxDerivativePath,
} from "./processing-policy";
import { sandboxManifestSource, sandboxProgramSource } from "./sandbox-program";

const SOURCE: string = sandboxProgramSource();

describe("the decoder the sandbox runs", () => {
  it("is valid JavaScript", () => {
    // Nothing else checks this. TypeScript sees the template literal, not what
    // it produces, and the first time the string is executed is inside a
    // sandbox on a deployment — where a syntax error reads as a decoder that
    // exited abnormally and parks the asset for an operator.
    expect(() => new Script(SOURCE)).not.toThrow();
  });

  it("applies the pixel limit this deployment decided on", () => {
    expect(SOURCE).toContain(`"limitInputPixels": ${SHARP_MAX_INPUT_PIXELS}`);
  });

  it("reads the file from, and writes renditions to, the agreed paths", () => {
    expect(SOURCE).toContain(SANDBOX_INPUT_PATH);
    expect(SOURCE).toContain(SANDBOX_OUTPUT_DIR);
    for (const spec of DERIVATIVE_SPECS) {
      expect(SOURCE).toContain(sandboxDerivativePath(spec));
      expect(SOURCE).toContain(`"quality": ${String(spec.quality)}`);
      expect(SOURCE).toContain(
        `"maxEdgePixels": ${String(spec.maxEdgePixels)}`,
      );
    }
  });

  it("carries no unresolved interpolation, so nothing about an asset is in it", () => {
    // The source is built from this repository's own numbers and literals. A
    // surviving template marker would mean something was meant to be filled in
    // per asset, which is exactly what must never happen here.
    expect(SOURCE).not.toContain("${");
  });

  it("reports only the enumerated failures, and never a decoder message", () => {
    // Every rejection goes through one helper called with a literal, so the set
    // of literals it is called with is the set of failures it can report.
    const reported: string[] = [
      ...SOURCE.matchAll(/reject\("([a-z-]+)"\)/gu),
    ].map((match) => match[1] ?? "");

    expect([...new Set(reported)].sort()).toEqual(
      [...sandboxFailureCodeSchema.options].sort(),
    );
    // What makes reading the literals above a complete answer: there is exactly
    // one place in the script that can emit a rejection at all. Inline a second
    // `report({ outcome: "rejected", ... })` anywhere — with a variable for the
    // reason, which is how libvips text would get out — and the scan above
    // would still pass while this fails.
    expect(SOURCE.split('outcome: "rejected"')).toHaveLength(2);
    // The two shapes that would let libvips choose text: interpolating a caught
    // error, or handing one to the report.
    expect(SOURCE).not.toContain("error.message");
    expect(SOURCE).not.toContain("catch (");
  });

  it("exits non-zero rather than reporting anything for a failure it does not recognize", () => {
    expect(SOURCE).toContain("process.exitCode = 1");
  });

  it("strips the original's metadata by re-encoding through rotate()", () => {
    expect(SOURCE).toContain(".rotate()");
    // Keeping metadata would carry EXIF and GPS from the original into a
    // derivative the UI serves.
    expect(SOURCE).not.toContain("withMetadata");
  });

  it("requires only the decoder and Node's own modules", () => {
    const required: string[] = [
      ...SOURCE.matchAll(/require\("([^"]+)"\)/gu),
    ].map((match) => match[1] ?? "");

    expect(required.sort()).toEqual([
      "node:crypto",
      "node:fs",
      "node:path",
      "sharp",
    ]);
  });

  it("never enlarges a small original into a bigger rendition", () => {
    expect(SOURCE).toContain("withoutEnlargement: true");
  });
});

describe("the manifest the sandbox installs into", () => {
  it("is private and named after nothing publishable", () => {
    const manifest: unknown = JSON.parse(sandboxManifestSource());

    expect(manifest).toEqual({
      name: "asset-processing-sandbox",
      private: true,
      version: "0.0.0",
    });
  });
});
