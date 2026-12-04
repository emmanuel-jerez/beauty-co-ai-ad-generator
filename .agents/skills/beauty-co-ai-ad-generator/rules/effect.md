# Effect

## Version And Scope

- This repository is pinned to Effect 3.22.1. Use the APIs available in that
  version and let the installed types settle exact signatures.
- Effect Solutions and current upstream Effect documentation describe the
  Effect 4 API surface. Treat their patterns as advisory and map every one to
  its Effect 3 equivalent before using it here.
- Runtime imports from `effect` and `effect/*` belong only in `.server` modules.
  The ESLint configuration enforces this boundary so the Effect runtime cannot
  enter a browser bundle; type-only imports remain allowed elsewhere.
- `@effect/language-service` is registered in the `tsconfig.json` `plugins`
  list, so an editor pointed at the workspace TypeScript gets Effect-specific
  diagnostics and refactors. The same checks run headless as
  `pnpm check:effect-diagnostics`, which the pipeline's `verify` job gates on at
  the package's own default severities — beside `pnpm typecheck`, and outside
  `pnpm build`, because that script graph is pinned as the migration-free set
  Vercel may execute (invariant 11) and a check with nothing to say about
  migrations does not belong in it. The package's TypeScript-patching mode is
  deliberately unused: patching the installed compiler would write through
  pnpm's shared content-addressed store and into every other project on the
  machine.

## Programs, Errors, And Boundaries

- Wrap effectful functions and service methods with a named `Effect.fn`. Names
  make traces attributable to the operation that owns them.
- Represent expected domain and adapter failures in the typed error channel
  with `Data.TaggedError`. Do not turn expected failures into defects or flatten
  their `_tag` and authored-safe fields at a Promise boundary.
- Unknown exceptions from promise adapters are defects inside the Effect
  program. Use the repository's `adapterEffect` pattern to keep them out of the
  expected error channel. At every application Effect execution edge,
  synchronous or Promise-based, replace defect and interruption details with
  authored-safe boundary errors; never attach or expose a raw `Cause.squash`
  result to a caller that may log or report the complete error.
- Use the single shared Effect-to-Promise exit helper at asynchronous
  application run edges: `runEffectBoundary` in
  `app/lib/effect/execution-boundary.server.ts`. It rethrows a typed tagged
  failure as itself, and turns a defect and an interruption into two distinct
  authored-safe boundary errors. Do not add a second one; give the helper the
  operation name and the layer instead.
- Keep `enqueueOutboxEvent` and its transaction-bound write path Promise-only.
  A business write and its outbox event must still commit together before any
  Effect program starts external work.

## Observability And Safe Content

- Use `Effect.logInfo`, `Effect.logWarning`, and `Effect.logError` inside Effect
  programs instead of wrapping `console.*` in `Effect.sync`.
- Logs, tagged errors, persisted failures, and thrown boundary errors contain
  authored-safe literals and identifiers only. Never attach raw provider
  errors as a cause or expose secrets, credentials, private file URLs, prompts,
  or untrusted bytes.
- Where a caller catches what a boundary threw and logs it, log one string built
  from the error's message. Handing the error itself to `console.error` prints
  its stack, its cause, and every property something attached to it, which makes
  the log line's safety a property of every thrower rather than of the reader.
  `logFailure` in `app/lib/observability/failure-log.server.ts` is that reader
  for the whole repository; call it instead of writing another one.

## Cancellation, Retry, And Inputs

- Thread the `AbortSignal` supplied by `Effect.tryPromise` into an SDK operation
  whenever that pinned SDK supports cancellation. When a call must remain
  uncancellable, document the concrete ownership or consistency reason at the
  adapter. As of the pinned dependencies that divides cleanly: every
  `@vercel/blob` operation takes an `abortSignal`, and no database seam can —
  neither `@neondatabase/serverless` nor Drizzle's neon-serverless session
  accepts one on a query. The database seams also should not: each is a step of
  a claim protocol, where a write cancelled halfway is the state the protocol
  exists to prevent.
- Put a bounded timeout around each in-process retry attempt. Do not add retry
  backoff inside an invocation: the durable outbox retry ladder owns backoff,
  and timeout values come from the owning cron or processing budget rather than
  a guess. The timeout and the signal are one mechanism rather than two —
  expiring the deadline interrupts the fiber, which aborts the signal, which
  ends the call. That matters because a provider SDK runs a retry ladder of its
  own: `@vercel/blob` retries an unavailable store ten times with doubling
  backoff, well over a quarter of an hour, so a call with no deadline can
  outlast any cron budget without ever failing.
- Put the bound where the operation is described, not around the retry. A
  timeout inside the service method or adapter is re-applied every time the
  retry asks for the effect again, which is what makes it per attempt; a
  timeout wrapped around `Effect.retry` bounds the sequence and spends the whole
  budget on the first call that hangs.
- Read time and randomness inside the generator that executes the program,
  never while constructing the Effect: `yield* Clock.currentTimeMillis` rather
  than a `new Date()` in the function that returns the Effect. Keep explicit
  test overrides when the boundary already exposes them.
- Read a runtime variable through `processConfigProvider()` in
  `app/lib/env/config-source.server.ts`, which is also what hydrates `.env`. A
  module that reads `process.env` for itself is depending on some other import
  having run first, and that dependency fails silently: every `.env` value
  reads as absent and the code's defaults apply.
- A module the browser bundle can import may not import the server-only
  reader, and that is not a licence to read `process.env`. Keep the shape and
  the documented defaults in the shared module and put the reader in a
  `.server` sibling — `app/lib/storage/storage-policy.ts` and
  `storage-policy.server.ts` are the worked example.
- Only the Sentry enablement gate is exempt, in both halves that decide it: the
  boot instrumentation, which runs before the bundle exists and may import
  nothing from it, and the module-scope mirror of that gate in
  `app/entry.server.tsx`, which configures the error handler as the module
  loads. Both read platform-supplied variables that never come from `.env`.
- Vite's build-time constants are a different mechanism and outside this rule:
  `import.meta.env.DEV` is inlined at build time and reads no runtime variable.
  It is still not a way to decide anything about authorization — see invariant
  13 and `app/lib/auth/no-auth-bypass.test.ts`.

## Services And Tests

- Substitute dependencies through layers in Effect-program tests. Build fresh
  mutable or stateful test layers per test so state cannot leak between cases.
- Test time-dependent Effect programs with Effect's test clock rather than
  wall-clock sleeps, through `app/lib/effect/test-execution.server.ts`:
  `runOnTestClock` for a program with a deadline to reach, `runWithTestClock`
  for one that reads or compares moments, and `interruptOnceStarted` for one
  that must be interrupted at a definite point rather than after a poll. Tests
  of Promise facades should continue to exercise the Promise boundary directly.
- Prove a bound at the number a deployment will use. Virtual time costs nothing,
  so a test that advances the policy constant pins the production wiring, while
  a millisecond override only shows that some bound exists. Keep one test per
  overridable bound that passes its own value, because the parameter is itself a
  contract, and write it so that advancing only as far as the override is what
  ends the attempt.
- Do not poll a spy to find out that a program has started. `interruptOnceStarted`
  hands the fake a signal to open, so the moment of interruption is the moment
  the program arrived rather than whenever the next poll happened to look.
- `@effect/vitest` is deliberately absent, and installing it is not an oversight
  to correct: every release of its Effect 3 line requires `vitest@^3.2.0` against
  this repository's vitest 4, and the line that accepts vitest 4 requires an
  Effect 4 prerelease. `it.effect` is all it would add — `TestClock`,
  `TestContext`, and `Effect.makeLatch` all ship in the pinned `effect` itself.
- Thread request-scoped OIDC credentials explicitly. They rotate per request
  and must never be captured in a Layer or module-level cache.

## Deliberate Divergences

- Shared validation remains zod-based as required by invariant 14. Do not
  introduce Effect Schema or a parallel validation or branding system.
- Use `Data.TaggedError`, not `Schema.TaggedError`.
- Do not replace the configuration-variable reader with `Config.redacted`.
  Effect 3's redacted node hides which required variable is absent, while this
  repository must identify the authored-safe variable name.
- Do not redesign the React Router lifecycle around a shared `ManagedRuntime`,
  convert the module-singleton configuration readers into services, or replace
  the existing `Context.GenericTag` services solely to follow generic Effect
  guidance.
