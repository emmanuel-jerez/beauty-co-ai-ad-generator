/**
 * When to try again, when to stop, and when to conclude a dispatcher died.
 *
 * Pure, and deliberately so: every number here is a judgement call that will be
 * argued about, and an argument is much easier to have against a test than
 * against a query. `dispatcher.server.ts` applies these decisions; nothing in
 * this file knows what a database is.
 */

/**
 * How many times one event may be claimed before it is given up on.
 *
 * Five, with the backoff below, spans about seven and a half minutes of waiting
 * — long enough to ride out a provider's bad minute, short enough that a
 * genuinely broken event reaches `failed` while the person who caused it is
 * still at their desk. A larger budget does not make a permanent failure
 * succeed; it only delays the moment someone is told about it.
 *
 * What an operator sees today is longer than that, and the reason is worth
 * knowing before anyone re-tunes these numbers. Upload completion immediately
 * nudges newly committed work once, but a failed attempt is left to the
 * 15-minute reconciler: every delay below is shorter than that interval, so a
 * retry still waits for the next sweep. Re-derive this ladder when retryable
 * events themselves gain an immediate wake-up rather than changing the numbers
 * in isolation.
 */
export const DEFAULT_MAX_OUTBOX_ATTEMPTS = 5;

/** The first retry delay. Doubles with each further attempt. */
export const OUTBOX_RETRY_BASE_DELAY_MS = 30_000;

/** The ceiling the doubling stops at, so a long backlog still drains. */
export const OUTBOX_RETRY_MAX_DELAY_MS = 15 * 60 * 1_000;

/**
 * How long a row may sit in `dispatching` before its dispatcher is presumed
 * dead.
 *
 * Comfortably longer than the cron route's own deadline: a sweep that is merely
 * slow must never have its rows stolen by the next sweep, because that is how
 * one event gets delivered twice. Ten minutes against the dispatch route's
 * 300-second budget still leaves a wide margin for a hung network call the
 * runtime has not yet killed — and that budget is itself the ceiling, because
 * the platform kills the invocation at it whether or not the sweep agreed.
 */
export const OUTBOX_CLAIM_TIMEOUT_MS = 10 * 60 * 1_000;

/**
 * How long to wait before claiming an event again, given how many attempts it
 * has already consumed.
 *
 * Exponential and without jitter. Jitter exists to stop a fleet of workers
 * retrying in lockstep; this workspace runs one sweep on a schedule, against a
 * backlog measured in single digits, so jitter would buy nothing and cost a
 * policy that cannot be asserted exactly.
 */
export function outboxRetryDelayMs(attempts: number): number {
  const completed: number = Math.max(0, Math.floor(attempts) - 1);
  const delay: number = OUTBOX_RETRY_BASE_DELAY_MS * 2 ** completed;
  return Math.min(delay, OUTBOX_RETRY_MAX_DELAY_MS);
}

export type OutboxFailureOutcome =
  | { readonly kind: "retry"; readonly availableAt: Date }
  | { readonly kind: "exhausted" };

export interface OutboxFailureInput {
  /** Attempts consumed **including** the one that just failed. */
  readonly attempts: number;
  readonly maxAttempts?: number;
  readonly now: Date;
}

/**
 * What to do with an event whose dispatch just failed.
 *
 * `exhausted` is terminal on purpose: a row that used its whole budget is not
 * retried again automatically, because an event retried forever is an event
 * nobody is ever told about. It keeps its error and waits for a person.
 */
export function outboxFailureOutcome(
  input: OutboxFailureInput,
): OutboxFailureOutcome {
  const maxAttempts: number = input.maxAttempts ?? DEFAULT_MAX_OUTBOX_ATTEMPTS;
  if (input.attempts >= maxAttempts) {
    return { kind: "exhausted" };
  }
  return {
    kind: "retry",
    availableAt: new Date(
      input.now.getTime() + outboxRetryDelayMs(input.attempts),
    ),
  };
}

/**
 * The moment before which a still-`dispatching` row counts as abandoned.
 */
export function stalledClaimCutoff(
  now: Date,
  claimTimeoutMs: number = OUTBOX_CLAIM_TIMEOUT_MS,
): Date {
  return new Date(now.getTime() - claimTimeoutMs);
}
