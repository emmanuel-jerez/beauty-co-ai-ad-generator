import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { OUTBOX_CLAIM_TIMEOUT_MS } from "~/lib/outbox/dispatch-policy";
import { ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY } from "~/routes/api.cron.outbox-dispatch.policy";
import { ASSET_DERIVATIVE_CONTENT_TYPES } from "~/schemas/asset";
import {
  REQUIRED_DERIVATIVE_KINDS,
  type SandboxImageFormat,
} from "~/schemas/asset-processing";
import {
  STORAGE_CONTENT_TYPES,
  type StorageContentType,
} from "~/schemas/storage";

import {
  ASSET_PROCESSING_BATCH_SIZE,
  ASSET_PROCESSING_TIMEOUT_MS,
  DERIVATIVE_SPECS,
  DERIVATIVE_WRITE_CONCURRENCY,
  PROVIDER_ATTEMPT_TIMEOUT_MS,
  SANDBOX_DECODE_TIMEOUT_MS,
  SANDBOX_IMAGE,
  SANDBOX_INSTALL_NETWORK_POLICY,
  SANDBOX_INSTALL_TIMEOUT_MS,
  SANDBOX_OUTPUT_DIR,
  SANDBOX_TIMEOUT_MS,
  SHARP_MAX_INPUT_PIXELS,
  decodedFormatMatchesDeclaredType,
  sandboxDerivativePath,
  sandboxEncoderFormat,
} from "./processing-policy";

const HERE: string = dirname(fileURLToPath(import.meta.url));
const DISPATCH_ROUTE_PATH: string = resolve(
  HERE,
  "../../routes/api.cron.outbox-dispatch.ts",
);
const VERCEL_CONFIG_PATH: string = resolve(HERE, "../../../vercel.json");

function routeSource(): string {
  return readFileSync(DISPATCH_ROUTE_PATH, "utf8");
}

function routeLiteral(pattern: RegExp, what: string): number {
  const source: string = routeSource();
  const match: RegExpMatchArray | null = source.match(pattern);
  if (match?.[1] === undefined) {
    throw new Error(
      `Could not read ${what} from the outbox dispatch route. If the declaration moved, update this guardrail rather than deleting it.`,
    );
  }
  return Number(match[1]);
}

/**
 * The route's budget, read the way Vercel reads it: from the literal in the
 * source. `scripts/check-vercel-cron-config.mjs` proves the build saw the same
 * value; this only needs the number the module declares.
 */
function declaredRouteBudgetMs(): number {
  return (
    routeLiteral(
      /export const config = \{ maxDuration: (\d+) \}/u,
      "maxDuration",
    ) * 1_000
  );
}

/**
 * How many consumer attempts one claimed event may cost inside one invocation.
 *
 * A transient failure could otherwise start another sandbox inside the same
 * invocation. That factor multiplies the worst case as surely as the batch
 * does, so it is read from the workload policy and folded into the same
 * assertion rather than left as an assumption two modules apart.
 */
function declaredAttemptsPerEvent(): number {
  return (
    ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.inProcessConsumerRetries +
    1
  );
}

function routeRunsDeclaredWorkload(): boolean {
  const source: string = routeSource();
  return (
    /assetProcessingOutboxWorkload\(\{/u.test(source) &&
    /runOutboxSweep\(database, workload\)/u.test(source)
  );
}

function configuredCronSchedule(): string {
  const source: string = readFileSync(VERCEL_CONFIG_PATH, "utf8");
  const match: RegExpMatchArray | null = source.match(
    /"path": "\/api\/cron\/outbox-dispatch",\s*"schedule": "([^"]+)"/u,
  );
  if (match?.[1] === undefined) {
    throw new Error(
      "Could not read the outbox-dispatch schedule from vercel.json.",
    );
  }
  return match[1];
}

describe("the processing invocation budget", () => {
  it("runs exactly the declared asset-processing workload", () => {
    expect(routeRunsDeclaredWorkload()).toBe(true);
    expect(ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.claimLimit).toBe(
      ASSET_PROCESSING_BATCH_SIZE,
    );
  });

  it("lets a full batch finish inside the dispatch route's duration budget", () => {
    // Three numbers have to be read together: the batch is sized for a consumer
    // that starts a sandbox, the sweep decides how many attempts one event may
    // cost inside one invocation, and the route's budget is what the platform
    // enforces. Changing any one of them alone is how a sweep starts being
    // killed mid-asset.
    // The batch only belongs in this arithmetic if the route is really asking
    // for this workload; the test above is what makes that so.
    expect(
      ASSET_PROCESSING_BATCH_SIZE *
        declaredAttemptsPerEvent() *
        ASSET_PROCESSING_TIMEOUT_MS,
    ).toBeLessThan(declaredRouteBudgetMs());
  });

  it("leaves retry to the queue rather than paying for a second sandbox", () => {
    // Not merely arithmetic: an immediate in-process re-attempt would start a
    // second sandbox without the queue having decided the event deserves one.
    expect(declaredAttemptsPerEvent()).toBe(1);
  });

  it("stays well inside the outbox claim timeout, so a slow sweep keeps its rows", () => {
    expect(declaredRouteBudgetMs()).toBeLessThan(OUTBOX_CLAIM_TIMEOUT_MS);
  });

  it("lets a full batch of hung attempts finish inside the same budget", () => {
    // The arithmetic above is about attempts that behave. This is about the
    // ones that hang: the dispatcher's per-attempt bound is what they cost
    // instead, and it has to fit the same invocation, or bounding them would
    // only move where the platform's kill lands.
    expect(
      ASSET_PROCESSING_BATCH_SIZE *
        declaredAttemptsPerEvent() *
        ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch
          .consumerAttemptTimeoutMs,
    ).toBeLessThan(declaredRouteBudgetMs());
  });

  it("lets the per-asset deadline report before the dispatcher's backstop does", () => {
    // Which of the two fires matters to whoever reads the failure. The asset's
    // own deadline knows it was processing an asset; the dispatcher's bound
    // only knows a consumer did not come back, so it must be the looser one.
    expect(ASSET_PROCESSING_TIMEOUT_MS).toBeLessThan(
      ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.consumerAttemptTimeoutMs,
    );
  });

  it("declares serial execution as part of this workload's own budget", () => {
    expect(ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.concurrency).toBe(
      1,
    );
  });

  it("keeps the workload's duration and cadence aligned with Vercel", () => {
    expect(
      ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.cron.maxDurationSeconds * 1_000,
    ).toBe(declaredRouteBudgetMs());
    expect(ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.cron.schedule).toBe(
      configuredCronSchedule(),
    );
  });

  it("bounds one Blob call well inside the asset it belongs to", () => {
    // Two of these bracket the sandbox — the original in, the derivatives out —
    // and each may be retried once, so the deadline has to leave the sandbox
    // steps the room the guards below already claim.
    expect(PROVIDER_ATTEMPT_TIMEOUT_MS).toBeLessThan(
      ASSET_PROCESSING_TIMEOUT_MS,
    );
  });

  it("bounds each asset before the platform's own sandbox expiry does", () => {
    // The in-process deadline has to fire first: it interrupts the program,
    // which runs the scoped release. Platform expiry cannot run a finalizer.
    expect(ASSET_PROCESSING_TIMEOUT_MS).toBeLessThan(SANDBOX_TIMEOUT_MS);
  });

  it("keeps each command's own guard inside the per-asset deadline", () => {
    expect(SANDBOX_INSTALL_TIMEOUT_MS).toBeLessThan(
      ASSET_PROCESSING_TIMEOUT_MS,
    );
    expect(SANDBOX_DECODE_TIMEOUT_MS).toBeLessThan(ASSET_PROCESSING_TIMEOUT_MS);
  });

  it("writes derivatives serially until a higher bound is documented", () => {
    expect(DERIVATIVE_WRITE_CONCURRENCY).toBe(1);
  });
});

describe("the sandbox's install window", () => {
  it("reaches the package registry and nothing else", () => {
    expect(SANDBOX_INSTALL_NETWORK_POLICY.allow).toEqual([
      "registry.npmjs.org",
      "*.npmjs.org",
    ]);
  });

  it("runs a managed image with pnpm rather than an arbitrary one", () => {
    expect(SANDBOX_IMAGE).toBe("vercel/sandbox/node:24");
  });

  it("caps decoded pixels rather than trusting the upload size limit", () => {
    expect(SHARP_MAX_INPUT_PIXELS).toBeGreaterThan(0);
    expect(SHARP_MAX_INPUT_PIXELS).toBeLessThan(100_000_000);
  });
});

describe("the derivative specifications", () => {
  it("cover exactly the renditions a ready asset must have", () => {
    expect(DERIVATIVE_SPECS.map((spec) => spec.kind).sort()).toEqual(
      [...REQUIRED_DERIVATIVE_KINDS].sort(),
    );
  });

  it("only ever produce a format the UI is allowed to render", () => {
    for (const spec of DERIVATIVE_SPECS) {
      expect(ASSET_DERIVATIVE_CONTENT_TYPES).toContain(spec.contentType);
    }
  });

  it("make the thumbnail smaller than the preview", () => {
    const preview = DERIVATIVE_SPECS.find((spec) => spec.kind === "preview");
    const thumbnail = DERIVATIVE_SPECS.find(
      (spec) => spec.kind === "thumbnail",
    );

    expect(preview?.maxEdgePixels).toBeGreaterThan(
      thumbnail?.maxEdgePixels ?? Number.POSITIVE_INFINITY,
    );
  });

  it("names each sandbox file under the output directory, by rendition", () => {
    for (const spec of DERIVATIVE_SPECS) {
      expect(sandboxDerivativePath(spec)).toBe(
        `${SANDBOX_OUTPUT_DIR}/${spec.kind}.webp`,
      );
    }
  });

  it("keeps the encoder name and the file extension from drifting apart", () => {
    // The pair that matters is JPEG, where the encoder is "jpeg" and the
    // extension is "jpg" — one table decides both, so neither can be changed
    // alone.
    expect(sandboxEncoderFormat("image/jpeg")).toBe("jpeg");
    expect(sandboxEncoderFormat("image/png")).toBe("png");
    expect(sandboxEncoderFormat("image/webp")).toBe("webp");
  });
});

describe("the declared type against what actually decoded", () => {
  it("accepts every allowlisted upload type decoding as itself", () => {
    const pairs: ReadonlyArray<[StorageContentType, SandboxImageFormat]> = [
      ["image/jpeg", "jpeg"],
      ["image/png", "png"],
      ["image/webp", "webp"],
      ["image/avif", "avif"],
      ["image/gif", "gif"],
      ["image/tiff", "tiff"],
      ["image/svg+xml", "svg"],
    ];

    // Every admitted upload type needs an answer here, or a format could reach
    // the comparison with nothing to compare against.
    expect(pairs.map(([contentType]) => contentType).sort()).toEqual(
      [...STORAGE_CONTENT_TYPES].sort(),
    );
    for (const [contentType, decoded] of pairs) {
      expect(decodedFormatMatchesDeclaredType(contentType, decoded)).toBe(true);
    }
  });

  it("accepts AVIF reported as its HEIF container", () => {
    expect(decodedFormatMatchesDeclaredType("image/avif", "heif")).toBe(true);
  });

  it("refuses an SVG uploaded as a PNG, which is the attack this exists for", () => {
    expect(decodedFormatMatchesDeclaredType("image/png", "svg")).toBe(false);
  });

  it("refuses any other disagreement between declared and decoded", () => {
    expect(decodedFormatMatchesDeclaredType("image/jpeg", "png")).toBe(false);
    expect(decodedFormatMatchesDeclaredType("image/svg+xml", "jpeg")).toBe(
      false,
    );
    expect(decodedFormatMatchesDeclaredType("image/gif", "webp")).toBe(false);
  });
});
