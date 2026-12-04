/**
 * The one line a caught failure writes to the log.
 *
 * Anything that catches has to say something an operator can act on. What it
 * must not do is hand the caught value to `console.error` —
 * `console.error(prefix, error)` serializes the whole object, so a stack trace,
 * a `cause`, and any property the thrower happened to attach all reach the log.
 * That matters most where the thrower is a provider's SDK: a Neon driver error
 * carries the connection string it dialed, a Blob client error carries the URL
 * it signed.
 *
 * The internal programs above these call sites are careful about what they
 * throw (see `app/lib/effect/execution-boundary.server.ts`), but "careful at
 * the thrower" is a property that has to hold at every thrower forever,
 * including the ones inside `node_modules`. This is the one place that can make
 * it hold at the reader instead, so a catch that logs through `console` comes
 * through here. Inside an Effect program the logger is still `Effect.logError`.
 *
 * So exactly one string is read off the caught value, its message, and it is
 * truncated: a stack trace that arrives inside a message would otherwise
 * dominate the log line it is attached to. What the message itself says is
 * still the thrower's text, and that is the accepted edge of the guarantee:
 * the throwers here name a host, a variable, or a pathname in theirs, and a
 * thrower that put a credential in its message would need scrubbing rather
 * than a reader.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps it
 * out of the client bundle.
 */

/** Truncates a stack trace out of the log line it would otherwise dominate. */
const MAX_LOGGED_ERROR_LENGTH = 500;

export interface FailureLog {
  /**
   * The channel the line belongs to, bracketed at the head of it: `db`,
   * `storage/upload`, `cron/outbox-dispatch`. A literal, or literals composed
   * together — never a value a request or a provider supplied.
   */
  readonly scope: string;
  /**
   * What went wrong, in the caller's own words: `failed`, `configuration
   * failed`, `idle pool connection error`. A literal, for the same reason.
   */
  readonly summary: string;
  readonly error: unknown;
}

export function logFailure(entry: FailureLog): void {
  console.error(
    `[${entry.scope}] ${entry.summary}: ${describeFailure(entry.error)}`,
  );
}

function describeFailure(error: unknown): string {
  const message: string =
    error instanceof Error ? error.message : String(error);
  return message.length > MAX_LOGGED_ERROR_LENGTH
    ? `${message.slice(0, MAX_LOGGED_ERROR_LENGTH)}…`
    : message;
}
