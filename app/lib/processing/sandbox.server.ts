import {
  APIError,
  Sandbox,
  StreamError,
  type NetworkPolicy,
} from "@vercel/sandbox";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { sandboxManifestSource, sandboxProgramSource } from "./sandbox-program";
import {
  SANDBOX_DECODE_TIMEOUT_MS,
  SANDBOX_IMAGE,
  SANDBOX_INPUT_PATH,
  SANDBOX_INSTALL_NETWORK_POLICY,
  SANDBOX_INSTALL_TIMEOUT_MS,
  SANDBOX_MANIFEST_PATH,
  SANDBOX_REPORT_MAX_BYTES,
  SANDBOX_SCRIPT_PATH,
  SANDBOX_SHARP_VERSION,
  SANDBOX_TIMEOUT_MS,
  SANDBOX_VCPUS,
  sandboxDerivativePath,
  type DerivativeSpec,
} from "./processing-policy";
import { isTransportFailure } from "~/lib/net/transport-errors.server";

import { SandboxLifecycleError } from "./processing-errors.server";
import { parseSandboxReport } from "./sandbox-report.server";
import type { SandboxProcessingReport } from "~/schemas/asset-processing";

/**
 * The sandbox, as a scoped Effect resource.
 *
 * The shape here is the point of this module. A sandbox is the one thing in this
 * pipeline that costs money while it exists and that nothing else will clean up
 * on a normal timescale, so its lifetime is a `Scope` rather than a `finally`:
 * the release is registered the moment the sandbox exists — before any untrusted
 * byte is transferred into it — and Effect runs it on success, on a typed
 * failure, on a defect, and on interruption alike. The per-asset deadline in
 * `process-asset.server.ts` is an interruption, which is why that path is the
 * one worth having a test for.
 *
 * What a scope cannot do is survive the process. If the invocation is killed
 * outright, no in-process finalizer runs and the sandbox stays up until its own
 * `timeout` expires — which is why {@link SANDBOX_TIMEOUT_MS} exists and why
 * platform expiry, not this module, is the last line of defence.
 *
 * The methods are named after the pipeline's steps rather than after the SDK's,
 * so each one carries the operation its failures are reported under and so the
 * *order* they happen in is something a test can assert against a recorded call
 * log. Getting that order wrong is the security bug this whole directory is
 * arranged to prevent: `denyNetwork` before `transferOriginal`, every time.
 */
export interface ProcessingSandbox {
  /**
   * Put this repository's own decoder script in place and install the pinned
   * decoder. Runs while the network still reaches the registry and nothing
   * untrusted is in the sandbox.
   */
  readonly installDecoder: () => Effect.Effect<void, SandboxLifecycleError>;
  /** Cut the sandbox off from the network. Nothing untrusted enters before this. */
  readonly denyNetwork: () => Effect.Effect<void, SandboxLifecycleError>;
  /** Hand the untrusted original over the control plane. */
  readonly transferOriginal: (
    bytes: Uint8Array,
  ) => Effect.Effect<void, SandboxLifecycleError>;
  /** Run the decoder and read back the one line of JSON it prints. */
  readonly decode: () => Effect.Effect<
    SandboxProcessingReport,
    SandboxLifecycleError
  >;
  /** Collect one produced safe raster over the control plane. */
  readonly collectDerivative: (
    spec: DerivativeSpec,
  ) => Effect.Effect<Uint8Array, SandboxLifecycleError>;
}

/**
 * The slice of the Vercel Sandbox SDK this pipeline uses.
 *
 * Narrow on purpose, and not for tidiness: with the surface stated as five
 * methods, everything below can be exercised against a handle a test can write
 * by hand, and the SDK is reached in exactly one place —
 * {@link sandboxServiceLayer} — where the only thing left to get wrong is the
 * create parameters. A real `Sandbox` satisfies this structurally, so nothing is
 * adapted or cast on the way in.
 */
export interface SandboxHandle {
  readonly name: string;
  writeFiles(
    files: { path: string; content: string | Uint8Array }[],
    opts?: { signal?: AbortSignal },
  ): Promise<void>;
  runCommand(
    command: string,
    args?: string[],
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<{
    exitCode: number;
    stdout(): Promise<string>;
    stderr(): Promise<string>;
  }>;
  readFileToBuffer(
    file: { path: string },
    opts?: { signal?: AbortSignal },
  ): Promise<Uint8Array | null>;
  update(
    params: { networkPolicy?: NetworkPolicy },
    opts?: { signal?: AbortSignal },
  ): Promise<void>;
  stop(): Promise<unknown>;
}

/** How a sandbox is brought into existence. Substituted wholesale by tests. */
export type SandboxFactory = (signal: AbortSignal) => Promise<SandboxHandle>;

export interface SandboxService {
  /**
   * A sandbox that lives exactly as long as the surrounding `Scope`.
   *
   * The `Scope` in the requirements is what makes that a compiler-checked
   * promise rather than a convention: a caller cannot get one of these without
   * having declared where it ends.
   */
  readonly acquire: (
    assetId: string,
  ) => Effect.Effect<ProcessingSandbox, SandboxLifecycleError, Scope.Scope>;
}

export const SandboxService = Context.GenericTag<SandboxService>(
  "@beautyco/processing/sandbox",
);

/**
 * Classify a Vercel Sandbox SDK failure, or decline to.
 *
 * `undefined` means "this is not a failure mode this repository recognizes", and
 * the caller turns it into a defect rather than into retry state — the same rule
 * `app/lib/db/database-errors.server.ts` and the Blob boundary follow. A 5xx or
 * a rate limit is worth another attempt; a 4xx means this application asked for
 * something wrong, and repeating it will not help.
 */
export function classifySandboxFailure(
  error: unknown,
): "transient" | "terminal" | undefined {
  if (error instanceof StreamError) {
    // The stream ends when the sandbox goes away underneath a running command.
    return "transient";
  }
  if (isTransportFailure(error)) {
    // The SDK does not wrap these: after its own internal retries it rethrows
    // whatever `fetch` rejected with. Without this arm a dropped connection to
    // the control plane would be a defect, which fails the whole scheduled
    // sweep instead of the one asset that was in flight.
    return "transient";
  }
  if (!(error instanceof APIError)) return undefined;
  const status: number = error.response.status;
  if (status === 408 || status === 429 || status >= 500) return "transient";
  return "terminal";
}

/** True when the sandbox this release was given is already gone. */
export function isAlreadyGone(error: unknown): boolean {
  return (
    error instanceof APIError &&
    (error.response.status === 404 ||
      error.response.status === 409 ||
      error.response.status === 410)
  );
}

interface SandboxOperationOptions<A> {
  readonly operation: SandboxLifecycleError["operation"];
  readonly assetId: string;
  readonly message: string;
  readonly run: (signal: AbortSignal) => Promise<A>;
}

/**
 * One SDK call as an Effect, with the abort signal wired through.
 *
 * The signal is the half that makes interruption mean something: without it an
 * interrupted fiber would leave the underlying request running and the scope
 * would try to release a sandbox that is still being talked to. With it, a
 * deadline that expires mid-command cancels the command and then releases.
 */
const sandboxOperation: <A>(
  options: SandboxOperationOptions<A>,
) => Effect.Effect<A, SandboxLifecycleError> = Effect.fn(
  "processing.sandbox.operation",
)(function <A>(options: SandboxOperationOptions<A>) {
  return Effect.tryPromise({
    try: options.run,
    catch: (error: unknown) => {
      const classification = classifySandboxFailure(error);
      return classification === undefined
        ? ({ _tag: "Defect", defect: error } as const)
        : ({
            _tag: "Expected",
            error: new SandboxLifecycleError({
              classification,
              operation: options.operation,
              assetId: options.assetId,
              message: options.message,
            }),
          } as const);
    },
  }).pipe(
    Effect.catchAll((failure) =>
      failure._tag === "Expected"
        ? Effect.fail(failure.error)
        : Effect.die(failure.defect),
    ),
  );
});

/** A failure this module raises itself, with no SDK error behind it. */
function lifecycleFailure(
  operation: SandboxLifecycleError["operation"],
  assetId: string,
  classification: SandboxLifecycleError["classification"],
  message: string,
): SandboxLifecycleError {
  return new SandboxLifecycleError({
    classification,
    operation,
    assetId,
    message,
  });
}

const MAX_LOGGED_INSTALL_OUTPUT = 500;

/**
 * Truncated installer output, safe to log because it happens before any
 * untrusted byte exists in the sandbox: nothing an uploader supplied can be in
 * it. The same courtesy is deliberately not extended to the decoder's output.
 */
function describeInstallFailure(stderr: string, stdout: string): string {
  const combined: string = (stderr.trim() === "" ? stdout : stderr).trim();
  return combined.length > MAX_LOGGED_INSTALL_OUTPUT
    ? `${combined.slice(0, MAX_LOGGED_INSTALL_OUTPUT)}…`
    : combined;
}

/**
 * The sandbox-side protocol, bound to one handle and one asset.
 *
 * Exported because it is the unit worth testing: every ordering rule, every
 * classification, and every refusal in this file is in here, and a hand-written
 * handle exercises all of it without a Firecracker microVM.
 */
export function processingSandboxFor(
  sandbox: SandboxHandle,
  assetId: string,
): ProcessingSandbox {
  return {
    installDecoder: Effect.fn("processing.sandbox.installDecoder")(
      function* () {
        yield* sandboxOperation({
          operation: "install-decoder",
          assetId,
          message: "The processing sandbox could not be seeded.",
          run: (signal) =>
            sandbox.writeFiles(
              [
                {
                  path: SANDBOX_MANIFEST_PATH,
                  content: sandboxManifestSource(),
                },
                { path: SANDBOX_SCRIPT_PATH, content: sandboxProgramSource() },
              ],
              { signal },
            ),
        });

        const install = yield* sandboxOperation({
          operation: "install-decoder",
          assetId,
          message: "The processing sandbox could not install its decoder.",
          run: (signal) =>
            sandbox.runCommand(
              "pnpm",
              ["add", `sharp@${SANDBOX_SHARP_VERSION}`],
              { signal, timeoutMs: SANDBOX_INSTALL_TIMEOUT_MS },
            ),
        });

        if (install.exitCode !== 0) {
          const [stdout, stderr] = yield* Effect.all([
            sandboxOperation({
              operation: "install-decoder",
              assetId,
              message: "The processing sandbox's installer output was lost.",
              run: () => install.stdout(),
            }),
            sandboxOperation({
              operation: "install-decoder",
              assetId,
              message: "The processing sandbox's installer output was lost.",
              run: () => install.stderr(),
            }),
          ]);
          yield* Effect.logError(
            `[processing] decoder install failed for asset ${assetId}: ${describeInstallFailure(stderr, stdout)}`,
          );
          // Transient, and emphatically not a rejection: an installer that
          // cannot reach the registry says nothing whatever about the file.
          return yield* Effect.fail(
            lifecycleFailure(
              "install-decoder",
              assetId,
              "transient",
              "The processing sandbox could not install its decoder.",
            ),
          );
        }
      },
    ),

    denyNetwork: Effect.fn("processing.sandbox.denyNetwork")(() =>
      sandboxOperation({
        operation: "deny-network",
        assetId,
        message: "The processing sandbox's network could not be closed.",
        run: (signal) =>
          sandbox.update({ networkPolicy: "deny-all" }, { signal }),
      }),
    ),

    transferOriginal: Effect.fn("processing.sandbox.transferOriginal")(
      (bytes: Uint8Array) =>
        sandboxOperation({
          operation: "transfer-in",
          assetId,
          message: "The original could not be transferred into the sandbox.",
          run: (signal) =>
            sandbox.writeFiles([{ path: SANDBOX_INPUT_PATH, content: bytes }], {
              signal,
            }),
        }),
    ),

    decode: Effect.fn("processing.sandbox.decode")(function* () {
      const finished = yield* sandboxOperation({
        operation: "decode",
        assetId,
        message: "The processing sandbox could not run its decoder.",
        run: (signal) =>
          sandbox.runCommand("node", [SANDBOX_SCRIPT_PATH], {
            signal,
            timeoutMs: SANDBOX_DECODE_TIMEOUT_MS,
          }),
      });

      if (finished.exitCode !== 0) {
        // The decoder reports the failures it recognizes and exits zero. A
        // non-zero exit is this deployment's problem — a missing decoder, an
        // out-of-memory kill, a mistake in the script — so it is retried
        // rather than blamed on the upload. Its output is not logged: the
        // process had untrusted bytes in it.
        return yield* Effect.fail(
          lifecycleFailure(
            "decode",
            assetId,
            "transient",
            "The processing sandbox's decoder exited abnormally.",
          ),
        );
      }

      const stdout = yield* sandboxOperation({
        operation: "read-report",
        assetId,
        message: "The processing sandbox's report could not be read.",
        run: () => finished.stdout(),
      });

      if (stdout.length > SANDBOX_REPORT_MAX_BYTES) {
        return yield* Effect.fail(
          lifecycleFailure(
            "read-report",
            assetId,
            "invariant",
            "The processing sandbox printed more than a report.",
          ),
        );
      }

      return yield* parseSandboxReport(stdout, assetId);
    }),

    collectDerivative: Effect.fn("processing.sandbox.collectDerivative")(
      function* (spec: DerivativeSpec) {
        const path: string = sandboxDerivativePath(spec);
        const bytes = yield* sandboxOperation({
          operation: "transfer-out",
          assetId,
          message: "A derivative could not be transferred out of the sandbox.",
          run: (signal) => sandbox.readFileToBuffer({ path }, { signal }),
        });
        if (bytes === null) {
          return yield* Effect.fail(
            lifecycleFailure(
              "transfer-out",
              assetId,
              "invariant",
              "The processing sandbox reported a derivative it did not write.",
            ),
          );
        }
        return bytes;
      },
    ),
  };
}

/**
 * Stop the sandbox, and let nothing about that failure reach the caller.
 *
 * A scope finalizer cannot fail — and it should not, here: whether the asset
 * reached `ready` does not depend on the sandbox shutting down cleanly, and
 * turning a cleanup hiccup into a lost result would be exactly backwards. What
 * it must not do is stay silent, so a cleanup this application could not
 * complete is logged with the identifiers an operator needs and nothing else.
 * An already-stopped or expired sandbox is not a failure at all, which is what
 * makes the release idempotent — a retried event that finds a sandbox the
 * previous attempt already stopped completes its cleanup rather than reporting
 * one.
 *
 * No abort signal is passed on purpose. `Effect.acquireRelease` runs finalizers
 * uninterruptibly, and handing a cancellable request to the one operation that
 * exists to free a paid resource would be the wrong way round.
 */
export const releaseSandbox: (
  sandbox: SandboxHandle,
  assetId: string,
) => Effect.Effect<void> = Effect.fn("processing.sandbox.release")(function* (
  sandbox: SandboxHandle,
  assetId: string,
) {
  const result = yield* Effect.promise(async () => {
    try {
      await sandbox.stop();
      return { status: "stopped" } as const;
    } catch (error: unknown) {
      return { status: "failed", error } as const;
    }
  });
  if (result.status === "stopped" || isAlreadyGone(result.error)) return;
  yield* Effect.logError(
    `[processing] the processing sandbox could not be stopped: asset=${assetId} sandbox=${sandbox.name} classification=${classifySandboxFailure(result.error) ?? "unrecognized"}; it will be reclaimed when the platform expires it`,
  );
});

/**
 * What a processing sandbox is created as.
 *
 * Exported so the parameters can be asserted rather than reviewed. Two absences
 * are as load-bearing as anything present: no `env`, because the sandbox holds
 * no credential of any kind (§14, §18.2), and no `persistent`, because a
 * filesystem that survives one asset is a filesystem the next asset inherits.
 */
export function sandboxCreateParams(): {
  image: string;
  timeout: number;
  resources: { vcpus: number };
  networkPolicy: { allow: string[] };
  persistent: false;
} {
  return {
    image: SANDBOX_IMAGE,
    timeout: SANDBOX_TIMEOUT_MS,
    resources: { vcpus: SANDBOX_VCPUS },
    // Narrow, not open: the decoder install needs a registry and nothing else,
    // and `denyNetwork` closes even this before the file arrives.
    networkPolicy: { allow: [...SANDBOX_INSTALL_NETWORK_POLICY.allow] },
    persistent: false,
  };
}

/**
 * The sandbox service, over any way of making one.
 *
 * `Effect.acquireRelease` is the whole contract: the release is registered the
 * instant the sandbox exists, so every exit from the surrounding scope — success,
 * typed failure, defect, interruption — runs it.
 */
export function sandboxServiceLayerFrom(
  create: SandboxFactory,
): Layer.Layer<SandboxService> {
  const acquire: SandboxService["acquire"] = Effect.fn(
    "processing.sandbox.acquire",
  )((assetId: string) =>
    Effect.acquireRelease(
      sandboxOperation({
        operation: "create",
        assetId,
        message: "A processing sandbox could not be started.",
        run: (signal) => create(signal),
      }),
      (sandbox: SandboxHandle) => releaseSandbox(sandbox, assetId),
    ).pipe(Effect.map((sandbox) => processingSandboxFor(sandbox, assetId))),
  );

  return Layer.succeed(SandboxService, {
    acquire,
  });
}

/**
 * The live sandbox service.
 *
 * The SDK is left to find its own credential, which is the one place this
 * repository does not hand a secret over explicitly. It resolves the
 * request-scoped OIDC token the same way `storage-env.server.ts` does — from
 * the request in a deployment, from `VERCEL_OIDC_TOKEN` locally — and derives
 * the team and project from the token's own claims; its supported injection
 * seam wants all three, and only the token exists here, so passing a partial
 * set would mean re-deriving claims this repository has no business parsing.
 * Nothing is cached: the credential is resolved per call, inside the
 * invocation, exactly as the Blob boundary requires.
 *
 * "The same way" is the contract, not the module: this SDK pins `@vercel/oidc`
 * at 3.2.0 while the application and `@vercel/blob` share 3.8.4, so there are
 * two copies of that lookup in the tree implementing the same rule. Re-check
 * that they still agree when either SDK moves — a divergence would show up as
 * processing failing to authorize while storage keeps working.
 */
export function sandboxServiceLayer(): Layer.Layer<SandboxService> {
  return sandboxServiceLayerFrom((signal) =>
    Sandbox.create({ ...sandboxCreateParams(), signal }),
  );
}
