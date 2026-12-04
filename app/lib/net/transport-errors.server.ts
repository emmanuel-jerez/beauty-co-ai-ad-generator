/**
 * Recognizing a failure that never reached the other end.
 *
 * Every platform SDK in this repository is a `fetch` call underneath, and none
 * of them wraps a transport failure in its own error type: the Vercel Sandbox
 * client rethrows whatever `fetch` rejected with after its internal retries, and
 * the Blob client does the same once its own retry budget is spent. So a dropped
 * connection arrives at an adapter boundary as a bare `TypeError` — the one shape
 * that is neither a recognized provider error nor a mistake in this repository.
 *
 * That distinction is load-bearing rather than tidy. Adapters here turn an
 * unrecognized rejection into a defect on purpose, so that a programming mistake
 * is never quietly filed as retry state. A defect is exactly the wrong answer
 * for a dropped connection, though: it fails the whole scheduled sweep rather
 * than the one record that was in flight, and it writes nothing to the record's
 * own error field. One predicate, shared by every adapter, is what keeps those
 * two rules from disagreeing.
 *
 * Deliberately narrow. Each arm below names a shape the platform produces, and
 * a `TypeError` this repository caused itself — calling something that is not a
 * function, reading a property of `undefined` — matches none of them and stays
 * a defect.
 */

/** What Node's system errors carry, and browsers' do not. */
function systemErrorCode(error: Error): string | undefined {
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

/**
 * Connection-level codes, as Node reports them. `EAI_AGAIN` is DNS; the rest
 * are the ordinary ways a socket ends before an answer arrives.
 */
const TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * The messages `fetch` itself rejects with. undici says "fetch failed" for a
 * connection it could not make and "terminated" for one that ended mid-body;
 * "Failed to fetch" is the browser spelling, which reaches server code through
 * SDKs that share one implementation with their browser build.
 */
const TRANSPORT_ERROR_MESSAGES: ReadonlySet<string> = new Set([
  "fetch failed",
  "terminated",
  "Failed to fetch",
  "network error",
]);

export function isTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  // A request this process gave up on: its own deadline, or an abort signal.
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;

  const code: string | undefined = systemErrorCode(error);
  if (code !== undefined && TRANSPORT_ERROR_CODES.has(code)) return true;

  if (!(error instanceof TypeError)) return false;
  if (TRANSPORT_ERROR_MESSAGES.has(error.message)) return true;

  // undici attaches the underlying system error as `cause`. A `TypeError` this
  // repository produced has none, which is what keeps a real mistake out.
  return error.cause !== undefined;
}
