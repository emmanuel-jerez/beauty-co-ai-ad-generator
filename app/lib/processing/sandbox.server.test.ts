import { APIError, StreamError } from "@vercel/sandbox";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Layer from "effect/Layer";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { interruptOnceStarted } from "~/lib/effect/test-execution.server";

import {
  SANDBOX_INPUT_PATH,
  SANDBOX_MANIFEST_PATH,
  SANDBOX_REPORT_MAX_BYTES,
  SANDBOX_SCRIPT_PATH,
  SANDBOX_SHARP_VERSION,
  DERIVATIVE_SPECS,
  sandboxDerivativePath,
} from "./processing-policy";
import type { SandboxLifecycleError } from "./processing-errors.server";
import {
  SandboxService,
  isAlreadyGone,
  classifySandboxFailure,
  processingSandboxFor,
  releaseSandbox,
  sandboxCreateParams,
  sandboxServiceLayerFrom,
  type ProcessingSandbox,
  type SandboxHandle,
} from "./sandbox.server";

const ASSET_ID = "22222222-2222-4222-8222-222222222222";

function apiError(status: number): APIError<unknown> {
  return new APIError(new Response("", { status }));
}

interface HandleOptions {
  readonly exitCodes?: Partial<Record<"pnpm" | "node", number>>;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly derivativeBytes?: Uint8Array | null;
}

interface FakeHandle extends SandboxHandle {
  readonly calls: string[];
  readonly written: Array<{ path: string; content: string | Uint8Array }>;
  readonly commands: Array<{ command: string; args: string[] }>;
  stopCount: number;
  stopError?: unknown;
}

/**
 * The SDK surface this module uses, written by hand.
 *
 * Everything in `sandbox.server.ts` except the four lines that call
 * `Sandbox.create` is exercised through one of these, which is the point of the
 * narrow handle: the ordering rules and the classifications are testable, and
 * what is left unproven is a parameter object this file also asserts directly.
 */
function fakeHandle(options: HandleOptions = {}): FakeHandle {
  const handle: FakeHandle = {
    name: "sandbox-under-test",
    calls: [],
    written: [],
    commands: [],
    stopCount: 0,
    writeFiles(files) {
      handle.calls.push("writeFiles");
      handle.written.push(...files);
      return Promise.resolve();
    },
    runCommand(command, args = []) {
      handle.calls.push(`runCommand:${command}`);
      handle.commands.push({ command, args: [...args] });
      const exitCode: number =
        command === "pnpm"
          ? (options.exitCodes?.pnpm ?? 0)
          : (options.exitCodes?.node ?? 0);
      return Promise.resolve({
        exitCode,
        stdout: () => Promise.resolve(options.stdout ?? ""),
        stderr: () => Promise.resolve(options.stderr ?? ""),
      });
    },
    readFileToBuffer() {
      handle.calls.push("readFileToBuffer");
      return Promise.resolve(
        options.derivativeBytes === undefined
          ? new Uint8Array([1, 2, 3])
          : options.derivativeBytes,
      );
    },
    update(params) {
      handle.calls.push(`update:${JSON.stringify(params)}`);
      return Promise.resolve();
    },
    stop() {
      handle.stopCount += 1;
      handle.calls.push("stop");
      return handle.stopError === undefined
        ? Promise.resolve(undefined)
        : Promise.reject(handle.stopError);
    },
  };
  return handle;
}

function report(): string {
  return JSON.stringify({
    outcome: "rejected",
    failure: "decode",
    checksumSha256: "a".repeat(64),
    sizeInBytes: 512,
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("how a processing sandbox is created", () => {
  it("runs a managed image with a bounded lifetime and a registry-only network", () => {
    expect(sandboxCreateParams()).toEqual({
      image: "vercel/sandbox/node:24",
      timeout: 180_000,
      resources: { vcpus: 2 },
      networkPolicy: { allow: ["registry.npmjs.org", "*.npmjs.org"] },
      persistent: false,
    });
  });

  it("passes the sandbox no environment at all, so it holds no credential", () => {
    expect(sandboxCreateParams()).not.toHaveProperty("env");
  });
});

describe("seeding the sandbox", () => {
  it("writes this repository's own decoder, then installs the pinned version", async () => {
    const handle = fakeHandle();

    await Effect.runPromise(
      processingSandboxFor(handle, ASSET_ID).installDecoder(),
    );

    expect(handle.written.map((file) => file.path)).toEqual([
      SANDBOX_MANIFEST_PATH,
      SANDBOX_SCRIPT_PATH,
    ]);
    expect(handle.commands).toEqual([
      { command: "pnpm", args: ["add", `sharp@${SANDBOX_SHARP_VERSION}`] },
    ]);
    expect(handle.calls.indexOf("writeFiles")).toBeLessThan(
      handle.calls.indexOf("runCommand:pnpm"),
    );
  });

  it("treats a failed install as infrastructure trouble rather than a bad file", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle({
      exitCodes: { pnpm: 1 },
      stderr: "ERR_PNPM_FETCH_404",
    });

    const error = await Effect.runPromise(
      Effect.flip(processingSandboxFor(handle, ASSET_ID).installDecoder()),
    );

    expect(error.operation).toBe("install-decoder");
    expect(error.classification).toBe("transient");
  });

  it("logs the installer's own output, which cannot contain anything untrusted yet", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle({
      exitCodes: { pnpm: 1 },
      stderr: "ERR_PNPM_FETCH_404 registry.npmjs.org",
    });

    await Effect.runPromise(
      Effect.flip(processingSandboxFor(handle, ASSET_ID).installDecoder()),
    );

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("ERR_PNPM_FETCH_404"),
    );
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(ASSET_ID));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("level=ERROR"));
  });
});

describe("closing the sandbox's network", () => {
  it("asks for deny-all, not a narrower allowlist", async () => {
    const handle = fakeHandle();

    await Effect.runPromise(
      processingSandboxFor(handle, ASSET_ID).denyNetwork(),
    );

    expect(handle.calls).toEqual(['update:{"networkPolicy":"deny-all"}']);
  });
});

describe("moving the file in", () => {
  it("writes it to the one path the decoder reads", async () => {
    const handle = fakeHandle();
    const bytes = new Uint8Array([9, 9, 9]);

    await Effect.runPromise(
      processingSandboxFor(handle, ASSET_ID).transferOriginal(bytes),
    );

    expect(handle.written).toEqual([
      { path: SANDBOX_INPUT_PATH, content: bytes },
    ]);
  });
});

describe("running the decoder", () => {
  it("parses the report it printed", async () => {
    const handle = fakeHandle({ stdout: report() });

    const parsed = await Effect.runPromise(
      processingSandboxFor(handle, ASSET_ID).decode(),
    );

    expect(parsed).toEqual({
      outcome: "rejected",
      failure: "decode",
      checksumSha256: "a".repeat(64),
      sizeInBytes: 512,
    });
    expect(handle.commands).toEqual([
      { command: "node", args: [SANDBOX_SCRIPT_PATH] },
    ]);
  });

  it("treats a non-zero exit as transient and never reads what it printed", async () => {
    const handle = fakeHandle({
      exitCodes: { node: 137 },
      stdout: "should not be read",
    });

    const error = await Effect.runPromise(
      Effect.flip(processingSandboxFor(handle, ASSET_ID).decode()),
    );

    expect(error.operation).toBe("decode");
    expect(error.classification).toBe("transient");
    // The process had an untrusted file in it, so its output is not collected
    // and cannot reach a log line or an error message.
    expect(error.message).not.toContain("should not be read");
  });

  it("refuses output larger than a report could possibly be", async () => {
    const handle = fakeHandle({
      stdout: "x".repeat(SANDBOX_REPORT_MAX_BYTES + 1),
    });

    const error = await Effect.runPromise(
      Effect.flip(processingSandboxFor(handle, ASSET_ID).decode()),
    );

    expect(error.operation).toBe("read-report");
    expect(error.classification).toBe("invariant");
  });
});

describe("collecting a rendition", () => {
  it("reads the path the specification names", async () => {
    const handle = fakeHandle();
    const spec = DERIVATIVE_SPECS[0];
    expect(spec).toBeDefined();
    if (spec === undefined) return;
    const readFile = vi.spyOn(handle, "readFileToBuffer");

    await Effect.runPromise(
      processingSandboxFor(handle, ASSET_ID).collectDerivative(spec),
    );

    expect(readFile).toHaveBeenCalledWith(
      { path: sandboxDerivativePath(spec) },
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("refuses a rendition the sandbox described but did not write", async () => {
    const handle = fakeHandle({ derivativeBytes: null });
    const spec = DERIVATIVE_SPECS[0];
    expect(spec).toBeDefined();
    if (spec === undefined) return;

    const error = await Effect.runPromise(
      Effect.flip(
        processingSandboxFor(handle, ASSET_ID).collectDerivative(spec),
      ),
    );

    expect(error.operation).toBe("transfer-out");
    expect(error.classification).toBe("invariant");
  });
});

describe("classifying an SDK failure", () => {
  it("counts overload, timeout, and server errors as worth another attempt", () => {
    expect(classifySandboxFailure(apiError(429))).toBe("transient");
    expect(classifySandboxFailure(apiError(408))).toBe("transient");
    expect(classifySandboxFailure(apiError(503))).toBe("transient");
    expect(
      classifySandboxFailure(new StreamError("EPIPE", "stream ended", "s1")),
    ).toBe("transient");
  });

  it("counts a rejected request as terminal, because repeating it will not help", () => {
    expect(classifySandboxFailure(apiError(400))).toBe("terminal");
    expect(classifySandboxFailure(apiError(403))).toBe("terminal");
  });

  it("counts a dropped connection to the control plane as worth another attempt", () => {
    // The SDK rethrows the raw `fetch` rejection after its own retries. Without
    // this arm the failure would be a defect, which fails the whole scheduled
    // sweep rather than the one asset in flight.
    expect(
      classifySandboxFailure(
        new TypeError("fetch failed", { cause: new Error("ECONNRESET") }),
      ),
    ).toBe("transient");
  });

  it("declines to classify anything it does not recognize", () => {
    expect(classifySandboxFailure(new Error("something else"))).toBeUndefined();
    expect(classifySandboxFailure("a string")).toBeUndefined();
    // A mistake in this repository stays a mistake.
    expect(
      classifySandboxFailure(new TypeError("x is not a function")),
    ).toBeUndefined();
  });

  it("recognizes an already-gone sandbox for the release path only", () => {
    expect(isAlreadyGone(apiError(404))).toBe(true);
    expect(isAlreadyGone(apiError(409))).toBe(true);
    expect(isAlreadyGone(apiError(410))).toBe(true);
    expect(isAlreadyGone(apiError(500))).toBe(false);
  });
});

describe("releasing a sandbox", () => {
  it("stops it", async () => {
    const handle = fakeHandle();

    await Effect.runPromise(releaseSandbox(handle, ASSET_ID));

    expect(handle.stopCount).toBe(1);
  });

  it("treats an already-stopped sandbox as a clean release, silently", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle();
    handle.stopError = apiError(404);

    await Effect.runPromise(releaseSandbox(handle, ASSET_ID));

    expect(logged).not.toHaveBeenCalled();
  });

  it("reports a cleanup it could not complete, with identifiers and nothing else", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle();
    handle.stopError = apiError(500);

    await Effect.runPromise(releaseSandbox(handle, ASSET_ID));

    expect(logged).toHaveBeenCalledWith(expect.stringContaining(ASSET_ID));
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("sandbox-under-test"),
    );
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("level=ERROR"));
  });

  it("never turns a failed cleanup into a failed program", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle();
    handle.stopError = new Error("an unrecognized cleanup failure");

    const exit = await Effect.runPromiseExit(releaseSandbox(handle, ASSET_ID));

    expect(Exit.isSuccess(exit)).toBe(true);
  });
});

describe("the scoped sandbox service", () => {
  function layerFor(handle: SandboxHandle): Layer.Layer<SandboxService> {
    return sandboxServiceLayerFrom(() => Promise.resolve(handle));
  }

  async function useSandbox(
    handle: SandboxHandle,
    body: (sandbox: ProcessingSandbox) => Effect.Effect<unknown>,
  ): Promise<Exit.Exit<unknown, SandboxLifecycleError>> {
    return Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* SandboxService;
          const sandbox = yield* service.acquire(ASSET_ID);
          return yield* body(sandbox);
        }),
      ).pipe(Effect.provide(layerFor(handle))),
    );
  }

  it("stops the sandbox when the scope closes successfully", async () => {
    const handle = fakeHandle();

    await useSandbox(handle, () => Effect.succeed("done"));

    expect(handle.stopCount).toBe(1);
  });

  it("stops the sandbox when the scope closes on a defect", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = fakeHandle();

    const exit = await useSandbox(handle, () =>
      Effect.die(new Error("inside the scope")),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
    expect(handle.stopCount).toBe(1);
  });

  it("stops the sandbox when the fiber is interrupted mid-use", async () => {
    const handle = fakeHandle();

    const exit = await interruptOnceStarted((started) =>
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* SandboxService;
          yield* service.acquire(ASSET_ID);
          return yield* Effect.async<never>(() => {
            started();
          });
        }),
      ).pipe(Effect.provide(layerFor(handle))),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.isInterrupted(exit.cause)).toBe(true);
    }
    expect(handle.stopCount).toBe(1);
  });

  it("turns an unrecognized creation failure into a defect rather than retry state", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* SandboxService;
          return yield* service.acquire(ASSET_ID);
        }),
      ).pipe(
        Effect.provide(
          sandboxServiceLayerFrom(() =>
            Promise.reject(new Error("an unrecognized SDK failure")),
          ),
        ),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      expect(Cause.dieOption(exit.cause)._tag).toBe("Some");
    }
  });

  it("turns a recognized creation failure into a typed transient failure", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* SandboxService;
          return yield* service.acquire(ASSET_ID);
        }),
      ).pipe(
        Effect.provide(
          sandboxServiceLayerFrom(() => Promise.reject(apiError(503))),
        ),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const failure = Cause.failureOption(exit.cause);
      expect(failure._tag).toBe("Some");
      if (failure._tag === "Some") {
        expect(failure.value.operation).toBe("create");
        expect(failure.value.classification).toBe("transient");
      }
    }
  });
});
