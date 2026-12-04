/**
 * How a test runs an Effect program.
 *
 * `execution-boundary.server.ts` is the production counterpart — how a program
 * stops being one and reaches a Promise caller. This is the counterpart tests
 * need, and it exists for the two things `Effect.runPromise` alone cannot give
 * them: time that only moves when the test moves it, and a definite moment to
 * interrupt at.
 *
 * Both come from the pinned Effect itself. `TestContext` supplies a `TestClock`
 * that every `Effect.timeout`, `Effect.sleep`, and `Clock.currentTimeMillis`
 * below it reads, so a program bounded at the policy's real number is proven
 * against that number rather than against a millisecond stand-in. `makeLatch`
 * supplies the handshake that replaces polling a spy until it has been called:
 * the program says when it has arrived, instead of the test guessing.
 *
 * `@effect/vitest` would package the same two things behind `it.effect`, and is
 * deliberately not installed — every release of its Effect 3 line requires
 * `vitest@^3.2.0` against this repository's vitest 4, and the line that accepts
 * vitest 4 requires an Effect 4 prerelease. The Effect rule records that.
 */

import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/TestClock";
import * as TestContext from "effect/TestContext";
import type * as TestServices from "effect/TestServices";

/**
 * Runs `program` with Effect's test services in place, so the clock it reads is
 * one the program itself can move with `TestClock`.
 *
 * This is the general form, for a program that has something to say about time
 * beyond waiting for it — the moment it reads, or the difference between the
 * moment it was described in and the moment it ran in.
 */
export function runWithTestClock<A, E>(
  program: Effect.Effect<A, E, TestServices.TestServices>,
): Promise<A> {
  return Effect.runPromise(Effect.provide(program, TestContext.TestContext));
}

/**
 * Runs `program` against Effect's test clock, advancing virtual time by
 * `advanceBy` once it is running.
 *
 * The advance has to cover every deadline the program is expected to reach,
 * including the ones a retry only schedules after an earlier one expires: a
 * single adjustment runs each sleep that comes due inside the window, in order.
 * Nothing here waits on the wall clock, so the number may be the production
 * budget rather than something a test is willing to sit through — which is what
 * lets a bound be proven at the value a deployment will actually use.
 */
export function runOnTestClock<A, E>(
  program: Effect.Effect<A, E>,
  advanceBy: Duration.DurationInput,
): Promise<A> {
  return runWithTestClock(
    Effect.gen(function* () {
      const fiber = yield* Effect.fork(program);
      yield* TestClock.adjust(advanceBy);
      return yield* Fiber.join(fiber);
    }),
  );
}

/**
 * Runs the program `build` returns until it calls `started`, then interrupts it
 * and hands back the resulting `Exit`.
 *
 * `build` receives the signal rather than the caller forking for itself, so the
 * fake that reports arrival cannot be wired up after the fiber is already
 * running. What a test asserts on the way in is that the program reached the
 * outside call at all; a program that never does hangs until vitest's own
 * timeout, which is a clearer failure than a poll that quietly retried.
 */
export function interruptOnceStarted<A, E>(
  build: (started: () => void) => Effect.Effect<A, E>,
): Promise<Exit.Exit<A, E>> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const latch = yield* Effect.makeLatch();
      const fiber = yield* Effect.fork(
        build(() => {
          latch.unsafeOpen();
        }),
      );
      yield* latch.await;
      return yield* Fiber.interrupt(fiber);
    }),
  );
}
