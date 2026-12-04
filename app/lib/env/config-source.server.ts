import * as Cause from "effect/Cause";
import type * as Config from "effect/Config";
import * as ConfigError from "effect/ConfigError";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { UnexpectedBoundaryError } from "~/lib/effect/execution-boundary.server";

import { ensureDotenvLoaded } from "./dotenv.server";

/**
 * Where server configuration comes from, and how a bad one is reported.
 *
 * Effect's `ConfigProvider` is the seam this repository reads every runtime
 * variable through, and this module is the only place that turns one into a
 * value or into an error. Two things are worth knowing about why it exists at
 * all rather than each consumer calling `Effect.runSync` for itself.
 *
 * The first is substitutability. A provider is an argument here, never an
 * ambient global, so a test proves a parser's behaviour by handing it a
 * provider rather than by mutating `process.env` and hoping it puts it back.
 * `envConfigProvider()` is what production uses too — the same construction
 * path, so a test is not exercising a different reader than the server does.
 *
 * The second is the failure contract. A configuration error is read by whoever
 * is trying to make a deploy work, so it has to name the variable and what was
 * expected of it; it is also read from a log, so it must never contain the
 * value, which is routinely a credential. Both halves are settled here:
 * `readConfig()` renders only the *path* and the *message* Effect carries, and
 * `config-variable.server.ts` is the only thing that authors those messages,
 * from static strings. A value has no route into one. Anything that is not a
 * configuration error leaves as the same authored-safe boundary error the
 * asynchronous edges throw (`app/lib/effect/execution-boundary.server.ts`),
 * because a defect here is as untrusted as one there.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle, and `@typescript-eslint/no-restricted-imports` in
 * `eslint.config.mjs` fails the lint when a non-server module imports `effect`
 * for anything but a type.
 */

/**
 * Read an env-like record as a provider.
 *
 * `ConfigProvider.fromMap` rather than `ConfigProvider.fromEnv()`, deliberately:
 * the two differ in how they join nested path segments and in the wording of
 * their own "missing" messages, and using one reader for the server and another
 * for tests would mean the tested lookup is not the deployed lookup. Every
 * variable here is a single flat upper-case name, which both providers resolve
 * identically, so the map loses nothing.
 *
 * Absent entries are dropped rather than passed through as `undefined`, because
 * `Map` treats a present-but-undefined key as present.
 */
export function envConfigProvider(
  env: NodeJS.ProcessEnv,
): ConfigProvider.ConfigProvider {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) {
      entries.push([name, value]);
    }
  }
  return ConfigProvider.fromMap(new Map(entries));
}

/**
 * The provider the server itself reads: this process's environment.
 *
 * Hydrating `.env` here is what makes the load order structural. Every reader in
 * the repository — the general server env, Clerk's keys, the cron secret, the
 * Blob store's credentials — reaches `process.env` through this function and
 * nothing else, so none of them can observe a half-loaded environment because
 * some unrelated module was or was not imported first.
 */
export function processConfigProvider(): ConfigProvider.ConfigProvider {
  ensureDotenvLoaded();
  return envConfigProvider(process.env);
}

/**
 * The process environment with request-scoped values layered over it.
 *
 * A few of the values this repository reads are not environment variables in a
 * deployed function at all: the platform delivers them per request and leaves
 * `process.env` without them, while a local run has the same value sitting in
 * `.env`. Reading such a value needs both sources, and it still needs the rest
 * of the environment beside it, because the config it belongs to also names
 * variables that are genuinely environmental.
 *
 * The overlay wins. A request-scoped value is the one the platform issued for
 * *this* request, so where both exist — a developer machine that pulled a
 * token into `.env` and is now serving a request that carries a fresher one —
 * the request's value is the correct one to use.
 *
 * Same construction path as `processConfigProvider`, deliberately: one reader,
 * one set of lookup semantics, and dotenv hydrated before either is consulted.
 */
export function requestScopedConfigProvider(
  overrides: Readonly<Record<string, string>>,
): ConfigProvider.ConfigProvider {
  ensureDotenvLoaded();
  return envConfigProvider({ ...process.env, ...overrides });
}

export interface ReadConfigOptions {
  readonly provider: ConfigProvider.ConfigProvider;
  /**
   * Builds the thrown message from the rendered issues. Owned by the caller so
   * each configuration group keeps its own sentence about where its values
   * live, and so this module never has to know about any of them.
   */
  readonly failure: (issues: string) => string;
}

/**
 * Load a config against a provider, or throw one sanitized error.
 *
 * Synchronous on purpose. Every consumer is a lazily-initialized module
 * accessor or an adapter constructor, none of which can become `async` without
 * turning "read a variable" into a boundary every caller has to await, and
 * neither the map provider nor the descriptors in
 * `config-variable.server.ts` do any I/O.
 */
export function readConfig<A>(
  config: Config.Config<A>,
  options: ReadConfigOptions,
): A {
  const exit = Effect.runSyncExit(
    Effect.withConfigProvider(config, options.provider),
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }

  const failure = Cause.failureOption(exit.cause);
  if (Option.isNone(failure)) {
    // Not a configuration problem: a defect in this module or a provider that
    // suspended. Reporting it as an invalid variable would send an operator
    // looking for a value to fix that is not wrong.
    //
    // The defect itself stops here, and deliberately does not travel on
    // `cause`. A configuration read is the first thing a deploy does, so its
    // error is the one most likely to be printed whole — by a platform log, by
    // an error reporter, by a `console.error(error)` — and a provider that
    // suspended holds whatever it was given, which for this module's callers is
    // routinely a credential. What is left is enough to act on: the operation
    // that failed, and the fact that no variable is to blame for it.
    throw new UnexpectedBoundaryError("the configuration read");
  }
  throw new Error(options.failure(renderConfigError(failure.value)));
}

/**
 * Render a `ConfigError` as `NAME: reason` clauses.
 *
 * Only the path and the message are read, and both halves of that are the
 * point: the path is a variable name, and every message reaching here was
 * written as a literal in `config-variable.server.ts`. There is no branch that
 * can put a loaded value into this string.
 *
 * `And` and `Or` both join with `; `. They arise from different combinators —
 * `Config.all` produces `And`, a fallback produces `Or` — but an operator
 * reading a failed deploy wants the list of what is wrong, not the shape of
 * the combinator tree that found it.
 */
function renderConfigError(error: ConfigError.ConfigError): string {
  return ConfigError.reduceWithContext(error, undefined, {
    andCase: (_context: undefined, left: string, right: string) =>
      joinIssues(left, right),
    orCase: (_context: undefined, left: string, right: string) =>
      joinIssues(left, right),
    invalidDataCase: (
      _context: undefined,
      path: Array<string>,
      message: string,
    ) => describeIssue(path, message),
    missingDataCase: (
      _context: undefined,
      path: Array<string>,
      message: string,
    ) => describeIssue(path, message),
    sourceUnavailableCase: (
      _context: undefined,
      path: Array<string>,
      message: string,
    ) => describeIssue(path, message),
    unsupportedCase: (
      _context: undefined,
      path: Array<string>,
      message: string,
    ) => describeIssue(path, message),
  });
}

function joinIssues(left: string, right: string): string {
  if (left === "") return right;
  if (right === "") return left;
  return `${left}; ${right}`;
}

function describeIssue(path: Array<string>, message: string): string {
  return path.length === 0 ? message : `${path.join(".")}: ${message}`;
}
