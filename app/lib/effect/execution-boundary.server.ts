import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";

/**
 * Where an Effect program stops being an Effect program.
 *
 * This repository deliberately has no shared runtime: React Router owns the
 * request lifecycle, and each feature runs its own program at its own edge (see
 * the Effect rule in the agent guidance). What every one of those edges owes its
 * caller is identical, though, so it is settled once here rather than per
 * feature.
 *
 * An Exit carries three outcomes worth telling apart, and each has a different
 * obligation:
 *
 * - An **expected failure** is a `Data.TaggedError` this repository authored. Its
 *   fields are literals and identifiers by construction, so it is rethrown as
 *   itself. A caller keeps `_tag` and `classification` and can branch on them;
 *   flattening it into `new Error(message)` threw that away for nothing.
 * - A **defect** is an unknown exception — most often a provider rejection that
 *   `adapterEffect` refused to launder into the expected channel. Its content is
 *   untrusted: a driver error carries connection strings, a provider error
 *   carries request URLs. It never leaves this boundary. The caller gets an
 *   authored sentence and nothing else — no `cause`, no property a platform
 *   error reporter or a `console.error(error)` could walk into.
 * - An **interruption** is not a failure at all: the invocation was cancelled,
 *   nothing is wrong with the data, and a retry is the right answer. It gets its
 *   own error type so an operator reading a log can tell "we were stopped" from
 *   "something broke".
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

/**
 * Effect's default logger writes every level through `console.log`. Keeping its
 * stable string format while restoring warn/error console severity is what lets
 * Vercel's log capture and the Sentry console-breadcrumb integration classify a
 * line the program logged. Provided here so every boundary logs alike.
 */
const BOUNDARY_LOGGER_LAYER: Layer.Layer<never> = Logger.replace(
  Logger.defaultLogger,
  Logger.withLeveledConsole(Logger.stringLogger),
);

/**
 * What a boundary throws for a defect.
 *
 * The message names the operation and says nothing about the defect, on purpose:
 * every caller of this boundary logs what it catches, and a cron log line is
 * read by whoever has access to the log rather than by whoever is cleared for
 * the connection string in it.
 */
export class UnexpectedBoundaryError extends Error {
  readonly operation: string;

  constructor(operation: string) {
    super(`An unexpected internal failure ended ${operation}.`);
    this.name = "UnexpectedBoundaryError";
    this.operation = operation;
  }
}

/** What a boundary throws when the invocation was cancelled rather than broken. */
export class InterruptedBoundaryError extends Error {
  readonly operation: string;

  constructor(operation: string) {
    super(`Interrupted before ${operation} finished.`);
    this.name = "InterruptedBoundaryError";
    this.operation = operation;
  }
}

export interface EffectBoundaryOptions<R> {
  /**
   * Authored-safe name of the work being run, read straight into a thrown
   * message. A literal, always — never a value, an identifier from a request,
   * or anything a provider supplied.
   */
  readonly operation: string;
  /** The services the program needs. Fully provided: nothing is ambient here. */
  readonly layer: Layer.Layer<R>;
}

/**
 * Run an Effect program at an application boundary and return its value, or
 * throw exactly one of the three outcomes above.
 *
 * `E extends Error` is the whole contract on the failure channel: a boundary
 * rethrows the failure itself, so a program whose expected failures were not
 * `Error`s would reject a Promise with a non-error and every `catch` above it
 * would have to guess. Every expected failure in this repository is a
 * `Data.TaggedError`, which is one.
 */
export async function runEffectBoundary<A, E extends Error, R>(
  program: Effect.Effect<A, E, R>,
  options: EffectBoundaryOptions<R>,
): Promise<A> {
  const exit = await Effect.runPromiseExit(
    program.pipe(
      Effect.provide(options.layer),
      Effect.provide(BOUNDARY_LOGGER_LAYER),
    ),
  );
  if (Exit.isSuccess(exit)) return exit.value;

  // Failure first: a cause that carries both an expected failure and an
  // interruption is still most usefully reported as the failure, which is the
  // only one of the two that says anything about the data.
  const failure = Cause.failureOption(exit.cause);
  if (Option.isSome(failure)) throw failure.value;

  if (Cause.isInterrupted(exit.cause)) {
    throw new InterruptedBoundaryError(options.operation);
  }
  throw new UnexpectedBoundaryError(options.operation);
}
