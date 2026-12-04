import { inspect } from "node:util";

import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FiberId from "effect/FiberId";
import * as Layer from "effect/Layer";
import { describe, expect, it, vi } from "vitest";

import {
  InterruptedBoundaryError,
  UnexpectedBoundaryError,
  runEffectBoundary,
} from "./execution-boundary.server";

/**
 * The contract every feature's Promise facade inherits from this module.
 *
 * Three outcomes, three obligations, and the reason the middle one matters:
 * a defect is untrusted content, and every caller of this boundary logs what it
 * catches. So the assertions below do not merely check a message — they hand the
 * thrown error to the things that serialize an error in production (`inspect`,
 * `JSON.stringify`, `console.error`) and require a sentinel to survive none of
 * them.
 */

const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";

class SafeFailure extends Data.TaggedError("SafeFailure")<{
  readonly classification: "transient" | "terminal";
  readonly operation: "claim";
  readonly message: string;
}> {}

const OPERATION = "the test sweep";

interface Greeter {
  readonly greet: Effect.Effect<string>;
}
const Greeter = Context.GenericTag<Greeter>("test/Greeter");

/** Every way something in this repository turns an error into text. */
function serialize(error: unknown): string {
  const logged: Array<unknown> = [];
  const spy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: Array<unknown>) => {
      logged.push(...args);
    });
  try {
    console.error("[cron/test] failed", error);
  } finally {
    spy.mockRestore();
  }
  return [
    String(error),
    error instanceof Error ? String(error.stack) : "",
    inspect(error, { depth: null }),
    JSON.stringify(error, replaceErrors),
    logged.map((entry) => inspect(entry, { depth: null })).join(" "),
  ].join("\n");
}

/**
 * `JSON.stringify` skips an Error's own non-enumerable fields, so serializing
 * one plainly would pass these assertions without proving anything. This makes
 * every property of every nested error visible to them.
 */
function replaceErrors(_key: string, value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const own: Record<string, unknown> = {};
  for (const name of Object.getOwnPropertyNames(value)) {
    own[name] = Reflect.get(value, name);
  }
  return own;
}

describe("runEffectBoundary", () => {
  it("returns the program's value", async () => {
    await expect(
      runEffectBoundary(Effect.succeed(7), {
        operation: OPERATION,
        layer: Layer.empty,
      }),
    ).resolves.toBe(7);
  });

  it("provides the layer the program asked for", async () => {
    const program = Effect.gen(function* () {
      const greeter = yield* Greeter;
      return yield* greeter.greet;
    });

    await expect(
      runEffectBoundary(program, {
        operation: OPERATION,
        layer: Layer.succeed(Greeter, { greet: Effect.succeed("hello") }),
      }),
    ).resolves.toBe("hello");
  });

  it("rethrows an expected failure as itself, tag and all", async () => {
    // The reason this boundary exists. Flattening a tagged failure into
    // `new Error(message)` threw away the only two things a caller could have
    // branched on, and bought nothing: the fields are authored literals.
    const failure = new SafeFailure({
      classification: "transient",
      operation: "claim",
      message: "The test sweep could not claim work.",
    });

    const caught: unknown = await runEffectBoundary(Effect.fail(failure), {
      operation: OPERATION,
      layer: Layer.empty,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(SafeFailure);
    expect(caught instanceof SafeFailure ? caught._tag : "").toBe(
      "SafeFailure",
    );
    expect(caught instanceof SafeFailure ? caught.classification : "").toBe(
      "transient",
    );
    expect(caught instanceof Error ? caught.message : "").toBe(
      "The test sweep could not claim work.",
    );
  });

  it("preserves the tag through the named wrappers a program is built from", async () => {
    // Effect.fn re-presents a failure with the span trace attached. `_tag` and
    // the authored fields have to survive that, because the wrappers are how
    // every program in this repository is written.
    const failing = Effect.fn("test.claim")(function () {
      return Effect.fail(
        new SafeFailure({
          classification: "terminal",
          operation: "claim",
          message: "The test sweep gave up.",
        }),
      );
    });

    const caught: unknown = await runEffectBoundary(failing(), {
      operation: OPERATION,
      layer: Layer.empty,
    }).catch((error: unknown) => error);

    expect(caught instanceof SafeFailure ? caught._tag : "").toBe(
      "SafeFailure",
    );
    expect(caught instanceof SafeFailure ? caught.classification : "").toBe(
      "terminal",
    );
  });

  it("reports a defect as an authored boundary failure", async () => {
    const caught: unknown = await runEffectBoundary(
      Effect.die(new Error("implementation defect")),
      { operation: OPERATION, layer: Layer.empty },
    ).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(UnexpectedBoundaryError);
    expect(caught instanceof Error ? caught.message : "").toBe(
      "An unexpected internal failure ended the test sweep.",
    );
    expect(
      caught instanceof UnexpectedBoundaryError ? caught.operation : "",
    ).toBe(OPERATION);
  });

  it("lets nothing from the defect reach anything that serializes the error", async () => {
    // An unknown rejection is most often a driver or provider error, and those
    // carry connection strings and request URLs. The caller above this boundary
    // logs what it catches, so the defect has to stop here — not travel on
    // `cause`, not on a property, not in the stack.
    const caught: unknown = await runEffectBoundary(
      Effect.die(new Error(`connection failed: ${SENTINEL}`)),
      { operation: OPERATION, layer: Layer.empty },
    ).catch((error: unknown) => error);

    expect(caught instanceof Error ? caught.cause : "unset").toBeUndefined();
    expect(serialize(caught)).not.toContain(SENTINEL);
  });

  it("keeps a thrown non-error defect out of the boundary error too", async () => {
    // `Effect.tryPromise` hands over whatever was rejected, which is not always
    // an Error. A string carrying provider text is the same hazard.
    const caught: unknown = await runEffectBoundary(
      Effect.die(`rejected with ${SENTINEL}`),
      { operation: OPERATION, layer: Layer.empty },
    ).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(UnexpectedBoundaryError);
    expect(serialize(caught)).not.toContain(SENTINEL);
  });

  it("tells an interruption apart from a failure", async () => {
    // Cancellation is not a fault: the data is fine and the next scheduled run
    // is the answer. An operator reading a log has to be able to see that
    // without guessing.
    const caught: unknown = await runEffectBoundary(Effect.interrupt, {
      operation: OPERATION,
      layer: Layer.empty,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(InterruptedBoundaryError);
    expect(caught).not.toBeInstanceOf(UnexpectedBoundaryError);
    expect(caught instanceof Error ? caught.message : "").toBe(
      "Interrupted before the test sweep finished.",
    );
    expect(
      caught instanceof InterruptedBoundaryError ? caught.operation : "",
    ).toBe(OPERATION);
  });

  it("prefers the expected failure when the cause carries both", async () => {
    // Only one of the two says anything about the data, so that is the one the
    // caller gets.
    const failure = new SafeFailure({
      classification: "transient",
      operation: "claim",
      message: "The test sweep could not claim work.",
    });
    const both = Cause.parallel(
      Cause.fail(failure),
      Cause.interrupt(FiberId.none),
    );

    const caught: unknown = await runEffectBoundary(Effect.failCause(both), {
      operation: OPERATION,
      layer: Layer.empty,
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(SafeFailure);
  });

  it("logs through the leveled console so severity survives the boundary", async () => {
    // Effect's default logger sends every level through console.log. Vercel's
    // log capture and the Sentry console breadcrumbs classify by console
    // method, so a warning the program emitted has to arrive as one.
    const warnings: Array<unknown> = [];
    const errors: Array<unknown> = [];
    const warned = vi
      .spyOn(console, "warn")
      .mockImplementation((...args: Array<unknown>) => {
        warnings.push(...args);
      });
    const errored = vi
      .spyOn(console, "error")
      .mockImplementation((...args: Array<unknown>) => {
        errors.push(...args);
      });
    try {
      await runEffectBoundary(
        Effect.logWarning("[test] something worth noticing").pipe(
          Effect.zipRight(Effect.logError("[test] something worse")),
        ),
        { operation: OPERATION, layer: Layer.empty },
      );
    } finally {
      warned.mockRestore();
      errored.mockRestore();
    }

    expect(warnings).toHaveLength(1);
    expect(String(warnings[0])).toContain("level=WARN");
    expect(String(warnings[0])).toContain("[test] something worth noticing");
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("level=ERROR");
  });
});
