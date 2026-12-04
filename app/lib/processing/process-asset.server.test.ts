import { createHash } from "node:crypto";

import { DatabaseError } from "@neondatabase/serverless";
import { DrizzleQueryError } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  interruptOnceStarted,
  runOnTestClock,
} from "~/lib/effect/test-execution.server";
import { BlobGatewayError } from "~/lib/storage/blob-errors.server";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { sha256ChecksumSchema, type Sha256Checksum } from "~/schemas/asset";
import {
  ASSET_REJECTION_REASONS,
  type SandboxProcessingReport,
} from "~/schemas/asset-processing";
import {
  quarantinePathnameSchema,
  STORAGE_CONTENT_TYPES,
} from "~/schemas/storage";

import { assetProcessingServicesLayer } from "./asset-processing-services.server";
import { processAssetEffect } from "./process-asset.server";
import {
  DERIVATIVE_SPECS,
  PROVIDER_ATTEMPT_TIMEOUT_MS,
  type DerivativeSpec,
} from "./processing-policy";
import {
  SandboxLifecycleError,
  type AssetProcessingError,
} from "./processing-errors.server";
import { SandboxService, type ProcessingSandbox } from "./sandbox.server";
import type {
  AssetProcessingDao,
  AssetProcessingOutcome,
  ClaimAssetForProcessingResult,
} from "./processing.types";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const ORIGINAL = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function sha256(bytes: Uint8Array): Sha256Checksum {
  return sha256ChecksumSchema.parse(
    createHash("sha256").update(bytes).digest("hex"),
  );
}

/** Distinct bytes per rendition, so a mixed-up transfer would be visible. */
function derivativeBytes(kind: string): Uint8Array {
  return new TextEncoder().encode(`safe-raster-for-${kind}`);
}

/**
 * A rejection carries the same input report a processed outcome does, so the
 * caller can tell an unreadable file from one that arrived short.
 */
function rejectedReport(
  failure: "empty" | "decode" | "dimensions" | "encode",
): SandboxProcessingReport {
  return {
    outcome: "rejected",
    failure,
    checksumSha256: sha256(ORIGINAL),
    sizeInBytes: ORIGINAL.byteLength,
  };
}

function processedReport(): SandboxProcessingReport {
  return {
    outcome: "processed",
    format: "png",
    checksumSha256: sha256(ORIGINAL),
    pixelWidth: 2400,
    pixelHeight: 1600,
    sizeInBytes: ORIGINAL.byteLength,
    derivatives: [
      {
        kind: "preview",
        pixelWidth: 1600,
        pixelHeight: 1066,
        sizeInBytes: derivativeBytes("preview").byteLength,
        checksumSha256: sha256(derivativeBytes("preview")),
      },
      {
        kind: "thumbnail",
        pixelWidth: 400,
        pixelHeight: 266,
        sizeInBytes: derivativeBytes("thumbnail").byteLength,
        checksumSha256: sha256(derivativeBytes("thumbnail")),
      },
    ],
  };
}

interface SandboxHarness extends ProcessingSandbox {
  /** Every sandbox-side step, in the order it was asked for. */
  readonly steps: string[];
  readonly installDecoder: Mock<() => Effect.Effect<void>>;
  readonly denyNetwork: Mock<() => Effect.Effect<void>>;
  readonly transferOriginal: Mock<(bytes: Uint8Array) => Effect.Effect<void>>;
  readonly decode: Mock<
    () => Effect.Effect<SandboxProcessingReport, SandboxLifecycleError>
  >;
  readonly collectDerivative: Mock<
    (spec: DerivativeSpec) => Effect.Effect<Uint8Array, SandboxLifecycleError>
  >;
}

/**
 * A sandbox that records what it was asked to do, in order.
 *
 * The order is the assertion that matters most in this file: `deny-network` has
 * to come before `transfer-in`, every time, and no arrangement of mocks can make
 * that look right if it is not.
 */
function sandboxHarness(): SandboxHarness {
  const steps: string[] = [];
  const record = <A>(step: string, value: A): Effect.Effect<A> =>
    Effect.sync(() => {
      steps.push(step);
      return value;
    });

  return {
    steps,
    installDecoder: vi.fn(() => record("install-decoder", undefined)),
    denyNetwork: vi.fn(() => record("deny-network", undefined)),
    transferOriginal: vi.fn(() => record("transfer-in", undefined)),
    decode: vi.fn(() => record("decode", processedReport())),
    collectDerivative: vi.fn((spec: DerivativeSpec) =>
      record(`transfer-out:${spec.kind}`, derivativeBytes(spec.kind)),
    ),
  };
}

function sandboxLayer(harness: SandboxHarness): Layer.Layer<SandboxService> {
  return Layer.succeed(SandboxService, {
    acquire: () =>
      Effect.acquireRelease(
        Effect.sync(() => {
          harness.steps.push("acquire");
          return harness;
        }),
        () =>
          Effect.sync(() => {
            harness.steps.push("release");
          }),
      ),
  });
}

function claimed(): ClaimAssetForProcessingResult {
  return {
    status: "claimed",
    work: {
      assetId: ASSET_ID,
      pathname: quarantinePathnameSchema.parse(
        `quarantine/${ASSET_ID}/original.png`,
      ),
      contentType: "image/png",
    },
  };
}

function dao(
  claim: ClaimAssetForProcessingResult = claimed(),
): AssetProcessingDao {
  return {
    claimForProcessing: vi.fn(() => Promise.resolve(claim)),
    recordProcessed: vi.fn(() => Promise.resolve({ recorded: true as const })),
    recordRejected: vi.fn(() => Promise.resolve({ recorded: true as const })),
  };
}

function blobGateway(): BlobGateway {
  return {
    issueUploadToken: vi.fn(),
    createReadGrant: vi.fn(),
    head: vi.fn(),
    headIfExists: vi.fn(),
    delete: vi.fn(),
    readBytes: vi.fn(() => Promise.resolve(ORIGINAL)),
    writeBytes: vi.fn(() => Promise.resolve()),
  };
}

interface RunInput {
  readonly dao?: AssetProcessingDao;
  readonly blob?: BlobGateway;
  readonly harness?: SandboxHarness;
  readonly allowedContentTypes?: readonly (typeof STORAGE_CONTENT_TYPES)[number][];
  readonly inProcessProviderRetries?: number;
  /** Named by the cancellation suite where the bound itself is what is under test. */
  readonly providerAttemptTimeoutMs?: number;
}

interface ProgramUnderTest {
  readonly dao: AssetProcessingDao;
  readonly blob: BlobGateway;
  readonly harness: SandboxHarness;
  readonly effect: Effect.Effect<AssetProcessingOutcome, AssetProcessingError>;
}

function program(input: RunInput = {}): ProgramUnderTest {
  const processingDao: AssetProcessingDao = input.dao ?? dao();
  const blob: BlobGateway = input.blob ?? blobGateway();
  const harness: SandboxHarness = input.harness ?? sandboxHarness();
  return {
    dao: processingDao,
    blob,
    harness,
    effect: processAssetEffect({
      assetId: ASSET_ID,
      maximumOriginalBytes: 25 * 1024 * 1024,
      allowedContentTypes: input.allowedContentTypes ?? STORAGE_CONTENT_TYPES,
      ...(input.inProcessProviderRetries === undefined
        ? {}
        : { inProcessProviderRetries: input.inProcessProviderRetries }),
    }).pipe(
      Effect.provide(
        Layer.merge(
          input.providerAttemptTimeoutMs === undefined
            ? assetProcessingServicesLayer(processingDao, blob)
            : assetProcessingServicesLayer(
                processingDao,
                blob,
                input.providerAttemptTimeoutMs,
              ),
          sandboxLayer(harness),
        ),
      ),
    ),
  };
}

function databaseFailure(message: string, code: string): DrizzleQueryError {
  const error = new DatabaseError(message, 0, "error");
  error.code = code;
  return new DrizzleQueryError("private query", [], error);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("processing a quarantined asset", () => {
  it("closes the sandbox's network before the untrusted file ever enters it", async () => {
    const run = program();

    await Effect.runPromise(run.effect);

    expect(run.harness.steps).toEqual([
      "acquire",
      "install-decoder",
      "deny-network",
      "transfer-in",
      "decode",
      "transfer-out:preview",
      "transfer-out:thumbnail",
      "release",
    ]);
    expect(run.harness.steps.indexOf("deny-network")).toBeLessThan(
      run.harness.steps.indexOf("transfer-in"),
    );
  });

  it("reaches ready with a checksum, measured dimensions, and both renditions", async () => {
    const run = program();

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "ready",
      assetId: ASSET_ID,
      derivatives: 2,
    });
    expect(run.dao.recordProcessed).toHaveBeenCalledWith({
      assetId: ASSET_ID,
      checksumSha256: sha256(ORIGINAL),
      pixelWidth: 2400,
      pixelHeight: 1600,
      sizeInBytes: ORIGINAL.byteLength,
      derivatives: [
        {
          kind: "preview",
          pathname: `previews/${ASSET_ID}/preview.webp`,
          contentType: "image/webp",
          pixelWidth: 1600,
          pixelHeight: 1066,
          sizeInBytes: derivativeBytes("preview").byteLength,
          checksumSha256: sha256(derivativeBytes("preview")),
        },
        {
          kind: "thumbnail",
          pathname: `previews/${ASSET_ID}/thumbnail.webp`,
          contentType: "image/webp",
          pixelWidth: 400,
          pixelHeight: 266,
          sizeInBytes: derivativeBytes("thumbnail").byteLength,
          checksumSha256: sha256(derivativeBytes("thumbnail")),
        },
      ],
    });
  });

  it("stores every rendition's bytes before any row names them", async () => {
    const run = program();

    await Effect.runPromise(run.effect);

    expect(run.blob.writeBytes).toHaveBeenCalledTimes(DERIVATIVE_SPECS.length);
    expect(run.blob.writeBytes).toHaveBeenCalledWith(
      {
        pathname: `previews/${ASSET_ID}/preview.webp`,
        contentType: "image/webp",
        bytes: derivativeBytes("preview"),
      },
      expect.any(AbortSignal),
    );
    expect(
      vi.mocked(run.blob.writeBytes).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(run.dao.recordProcessed).mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("hands nothing but identifiers and counts back to its caller", async () => {
    const run = program();

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    // No derivative byte may cross out of the step that produced it (§10.8).
    expect(JSON.stringify(outcome)).not.toContain("safe-raster");
  });
});

describe("a file this pipeline refuses", () => {
  it("records the decoder's enumerated rejection as a fixed sentence", async () => {
    const harness = sandboxHarness();
    harness.decode.mockReturnValue(Effect.succeed(rejectedReport("decode")));
    const run = program({ harness });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "rejected",
      assetId: ASSET_ID,
      reasonKey: "decode",
    });
    expect(run.dao.recordRejected).toHaveBeenCalledWith({
      assetId: ASSET_ID,
      reason: ASSET_REJECTION_REASONS.decode,
      reasonKey: "decode",
    });
    expect(harness.collectDerivative).not.toHaveBeenCalled();
    expect(harness.steps.at(-1)).toBe("release");
  });

  it("refuses a file whose contents disagree with the type it was uploaded as", async () => {
    const harness = sandboxHarness();
    harness.decode.mockReturnValue(
      Effect.succeed({ ...processedReport(), format: "svg" }),
    );
    const run = program({ harness });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "rejected",
      assetId: ASSET_ID,
      reasonKey: "contentTypeMismatch",
    });
    expect(harness.collectDerivative).not.toHaveBeenCalled();
    expect(run.blob.writeBytes).not.toHaveBeenCalled();
  });

  it("refuses a type the deployment no longer admits, without starting a sandbox", async () => {
    const run = program({ allowedContentTypes: ["image/jpeg"] });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "rejected",
      assetId: ASSET_ID,
      reasonKey: "formatNotAllowed",
    });
    expect(run.harness.steps).toEqual([]);
    expect(run.blob.readBytes).not.toHaveBeenCalled();
  });

  it("reports the state it found when something else already finished the asset", async () => {
    const harness = sandboxHarness();
    harness.decode.mockReturnValue(Effect.succeed(rejectedReport("empty")));
    const processingDao = dao();
    vi.mocked(processingDao.recordRejected).mockResolvedValue({
      recorded: false,
      processingStatus: "ready",
    });
    const run = program({ dao: processingDao, harness });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "skipped",
      assetId: ASSET_ID,
      processingStatus: "ready",
    });
  });
});

describe("claiming the asset", () => {
  it("reports success for a replayed event whose work is already done", async () => {
    const run = program({
      dao: dao({ status: "already-terminal", processingStatus: "ready" }),
    });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome).toEqual({
      status: "skipped",
      assetId: ASSET_ID,
      processingStatus: "ready",
    });
    expect(run.harness.steps).toEqual([]);
  });

  it("fails terminally for an event naming an asset that does not exist", async () => {
    const run = program({ dao: dao({ status: "not-found" }) });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error._tag).toBe("AssetProcessingClaimError");
    expect(error.classification).toBe("terminal");
  });

  it("fails as an invariant breach when the asset has no recorded upload", async () => {
    const run = program({
      dao: dao({
        status: "not-claimable",
        processingStatus: "quarantined",
        detail: "no-upload-intent",
      }),
    });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error.classification).toBe("invariant");
    expect(error.message).toContain("no recorded upload");
  });

  it("fails as an invariant breach when the asset is in a state it may not touch", async () => {
    const run = program({
      dao: dao({
        status: "not-claimable",
        processingStatus: "uploading",
        detail: "unexpected-state",
      }),
    });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error.classification).toBe("invariant");
  });

  it("keeps an unrecognized database rejection in the defect channel", async () => {
    const processingDao = dao();
    const defect = new Error("processing DAO implementation defect");
    vi.mocked(processingDao.claimForProcessing).mockRejectedValue(defect);
    const run = program({ dao: processingDao });

    const exit = await Effect.runPromiseExit(run.effect);

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
  });

  it("never lets a database message reach the typed failure", async () => {
    const processingDao = dao();
    vi.mocked(processingDao.claimForProcessing).mockRejectedValue(
      databaseFailure("DATABASE_URL=must-not-escape", "08006"),
    );
    const run = program({ dao: processingDao });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error.classification).toBe("transient");
    expect(error.message).not.toContain("must-not-escape");
  });
});

describe("the bounded in-process retry", () => {
  it("retries a transient read once and then succeeds", async () => {
    const blob = blobGateway();
    vi.mocked(blob.readBytes)
      .mockRejectedValueOnce(
        new BlobGatewayError({
          classification: "transient",
          operation: "read",
          message: "Private Blob storage could not be read.",
        }),
      )
      .mockResolvedValueOnce(ORIGINAL);
    const run = program({ blob });

    const outcome: AssetProcessingOutcome = await Effect.runPromise(run.effect);

    expect(outcome.status).toBe("ready");
    expect(blob.readBytes).toHaveBeenCalledTimes(2);
  });

  it("does not retry a terminal read, and starts no sandbox for it", async () => {
    const blob = blobGateway();
    vi.mocked(blob.readBytes).mockRejectedValue(
      new BlobGatewayError({
        classification: "terminal",
        operation: "read",
        message: "The stored object is larger than this operation accepts.",
      }),
    );
    const run = program({ blob });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error.classification).toBe("terminal");
    expect(blob.readBytes).toHaveBeenCalledOnce();
    expect(run.harness.steps).toEqual([]);
  });

  it("gives up after the schedule is exhausted and leaves the durable retry to decide", async () => {
    const blob = blobGateway();
    vi.mocked(blob.writeBytes).mockRejectedValue(
      new BlobGatewayError({
        classification: "transient",
        operation: "write",
        message:
          "Private Blob storage could not complete a processing operation.",
      }),
    );
    const run = program({ blob });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error.classification).toBe("transient");
    expect(blob.writeBytes).toHaveBeenCalledTimes(2);
    expect(run.dao.recordProcessed).not.toHaveBeenCalled();
    expect(run.harness.steps.at(-1)).toBe("release");
  });
});

describe("the transfer into the sandbox", () => {
  it("retries rather than rejecting when the original did not arrive intact", async () => {
    const harness = sandboxHarness();
    // The decoder hashed something other than what was sent, which is what a
    // short or altered transfer looks like from here. Recorded as a bad file it
    // would be a permanent refusal of a good upload.
    harness.decode.mockReturnValue(
      Effect.succeed({
        ...processedReport(),
        checksumSha256: sha256ChecksumSchema.parse("f".repeat(64)),
      }),
    );
    const run = program({ harness });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error._tag).toBe("SandboxLifecycleError");
    expect(error.classification).toBe("transient");
    expect(run.dao.recordRejected).not.toHaveBeenCalled();
    expect(run.dao.recordProcessed).not.toHaveBeenCalled();
    expect(harness.collectDerivative).not.toHaveBeenCalled();
    expect(harness.steps.at(-1)).toBe("release");
  });

  it("retries rather than rejecting when a refused file also arrived corrupted", async () => {
    const harness = sandboxHarness();
    // The likelier shape of a bad transfer: short bytes do not decode, so the
    // decoder refuses them. Without comparing what it received, that refusal
    // would be recorded as the uploader's bad file — permanently.
    harness.decode.mockReturnValue(
      Effect.succeed({
        ...rejectedReport("decode"),
        checksumSha256: sha256ChecksumSchema.parse("f".repeat(64)),
      }),
    );
    const run = program({ harness });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error._tag).toBe("SandboxLifecycleError");
    expect(error.classification).toBe("transient");
    expect(run.dao.recordRejected).not.toHaveBeenCalled();
  });
});

describe("the transfer out of the sandbox", () => {
  it("refuses a rendition that did not arrive intact", async () => {
    const harness = sandboxHarness();
    harness.collectDerivative.mockReturnValue(
      Effect.succeed(new TextEncoder().encode("truncated")),
    );
    const run = program({ harness });

    const error = await Effect.runPromise(Effect.flip(run.effect));

    expect(error._tag).toBe("SandboxLifecycleError");
    expect(error.classification).toBe("transient");
    expect(run.blob.writeBytes).not.toHaveBeenCalled();
    expect(harness.steps.at(-1)).toBe("release");
  });
});

describe("the sandbox's scoped release", () => {
  it("runs after a successful asset", async () => {
    const run = program();

    await Effect.runPromise(run.effect);

    expect(run.harness.steps.filter((step) => step === "release")).toHaveLength(
      1,
    );
  });

  it("runs after a typed failure", async () => {
    const harness = sandboxHarness();
    harness.decode.mockReturnValue(
      Effect.fail(
        new SandboxLifecycleError({
          classification: "transient",
          operation: "decode",
          assetId: ASSET_ID,
          message: "The processing sandbox's decoder exited abnormally.",
        }),
      ),
    );
    const run = program({ harness });

    await Effect.runPromise(Effect.flip(run.effect));

    expect(harness.steps).toEqual([
      "acquire",
      "install-decoder",
      "deny-network",
      "transfer-in",
      "release",
    ]);
  });

  it("runs after a defect", async () => {
    const harness = sandboxHarness();
    harness.decode.mockReturnValue(
      Effect.die(new Error("a mistake in this repository")),
    );
    const run = program({ harness });

    const exit = await Effect.runPromiseExit(run.effect);

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
    expect(harness.steps.at(-1)).toBe("release");
  });

  it("runs after interruption, which is what the per-asset deadline causes", async () => {
    const harness = sandboxHarness();
    const run = program({ harness });

    const exit = await interruptOnceStarted((started) => {
      harness.decode.mockReturnValue(
        Effect.async<never>(() => {
          started();
        }),
      );
      return run.effect;
    });

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.isInterrupted(exit.cause)).toBe(true);
    }
    expect(harness.steps.at(-1)).toBe("release");
    expect(run.dao.recordProcessed).not.toHaveBeenCalled();
    expect(run.dao.recordRejected).not.toHaveBeenCalled();
  });
});

/**
 * What happens to a Blob call that never answers.
 *
 * Distinct from a store that fails, which is covered above. A call that neither
 * fails nor returns would otherwise sit inside the per-asset deadline until the
 * deadline killed the whole attempt and filed it as a sandbox failure —
 * `operation: "deadline"` on a run where no sandbox was ever started. Bounding
 * the call names what actually happened, and the abort signal stops the request
 * the attempt has given up on from running against nobody: the SDK retries an
 * unavailable store ten times with doubling backoff of its own.
 *
 * These run on Effect's test clock, so the layer under test carries the policy's
 * own thirty seconds — the number `processing-policy.ts` argues — rather than a
 * millisecond stand-in that only shows a bound exists. Two attempts at that
 * bound cost one clock adjustment and no real waiting.
 */
describe("a Blob operation that never answers", () => {
  // Exactly one attempt and its immediate re-attempt. Neither retry schedule
  // carries backoff — the durable outbox ladder owns that — so twice the bound
  // covers both and nothing more. A schedule that gained a delay would need
  // this to grow with it, and would hang here rather than fail if it did not.
  const BOTH_ATTEMPTS_MS = PROVIDER_ATTEMPT_TIMEOUT_MS * 2;

  it("names the operation that hung rather than the deadline that followed", async () => {
    const blob = blobGateway();
    vi.mocked(blob.readBytes).mockReturnValue(
      new Promise<Uint8Array>(() => {}),
    );
    const run = program({ blob });

    const error: AssetProcessingError = await runOnTestClock(
      Effect.flip(run.effect),
      BOTH_ATTEMPTS_MS,
    );

    expect(error._tag).toBe("AssetProcessingProviderError");
    expect(error.operation).toBe("read-original");
    expect(error.classification).toBe("transient");
    // Transient is what lets the outbox decide whether the asset is worth
    // another sandbox; a hung store says nothing about the file. Nothing was
    // started either — the original is read before a sandbox exists.
    expect(run.harness.steps).toEqual([]);
  });

  it("bounds each attempt rather than the sequence of them", async () => {
    // A bound around the retry as a whole would spend the whole budget on the
    // first hung read, and the second call below would never be made.
    const blob = blobGateway();
    vi.mocked(blob.readBytes).mockReturnValue(
      new Promise<Uint8Array>(() => {}),
    );
    const run = program({ blob });

    await runOnTestClock(Effect.flip(run.effect), BOTH_ATTEMPTS_MS);

    expect(blob.readBytes).toHaveBeenCalledTimes(2);
  });

  it("aborts the request it gave up on rather than leaving it running", async () => {
    const blob = blobGateway();
    const signals: AbortSignal[] = [];
    vi.mocked(blob.readBytes).mockImplementation(
      (_pathname, _maximumBytes, signal) => {
        if (signal !== undefined) signals.push(signal);
        return new Promise<Uint8Array>(() => {});
      },
    );
    const run = program({ blob });

    await runOnTestClock(Effect.flip(run.effect), BOTH_ATTEMPTS_MS);

    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal.aborted).toBe(true);
  });

  it("uses a caller's bound in place of the policy default", async () => {
    // The layer parameter exists so a caller can name a shorter deadline than
    // the per-asset budget implies. Advancing only as far as that bound ends
    // the attempt at all only because the override replaced the default.
    const CALLER_MS = 500;
    const blob = blobGateway();
    vi.mocked(blob.readBytes).mockReturnValue(
      new Promise<Uint8Array>(() => {}),
    );
    const run = program({ blob, providerAttemptTimeoutMs: CALLER_MS });

    const error: AssetProcessingError = await runOnTestClock(
      Effect.flip(run.effect),
      CALLER_MS * 2,
    );

    expect(error._tag).toBe("AssetProcessingProviderError");
  });

  it("aborts the request when the per-asset deadline interrupts the program", async () => {
    const blob = blobGateway();
    let observed: AbortSignal | undefined;

    await interruptOnceStarted((started) => {
      vi.mocked(blob.readBytes).mockImplementation(
        (_pathname, _maximumBytes, signal) => {
          observed = signal;
          started();
          return new Promise<Uint8Array>(() => {});
        },
      );
      return program({ blob }).effect;
    });

    expect(observed?.aborted).toBe(true);
  });

  it("leaves the outcome writes uncancellable", async () => {
    // Recorded at the adapter: the pinned driver takes no signal, and each of
    // these is the moment an asset stops being in flight. Asserted by arity so
    // that threading one through later has to be a decision.
    const run = program();

    await Effect.runPromise(run.effect);

    for (const call of [
      ...vi.mocked(run.dao.claimForProcessing).mock.calls,
      ...vi.mocked(run.dao.recordProcessed).mock.calls,
    ]) {
      expect(call).toHaveLength(1);
    }
  });
});
