/**
 * Graceful SIGTERM shutdown for the Node server runtime.
 *
 * Vercel sends SIGTERM when it scales down an idle function instance.
 * Without a handler the process is killed with exit code 143, and Vercel
 * records an error-level "Application exited with code 143 (SIGTERM)" log
 * line on every scale-down even when all requests completed successfully.
 * Flushing Sentry and exiting 0 keeps those shutdowns out of error logs and
 * alerting.
 *
 * The database pool is closed here too. It holds live WebSocket connections
 * to Neon, and an instance that disappears without ending them leaves Neon to
 * time them out — connections counted against the project's budget for
 * nothing. Closing is best-effort: it is bounded and its failures are swallowed,
 * so shutdown can neither hang nor fail on it.
 */

const SENTRY_FLUSH_TIMEOUT_MS = 2_000;

/**
 * The pool close needs its own bound, for the same reason the Sentry flush
 * takes one. `pool.end()` waits for in-flight queries, and the failure this
 * whole module exists to avoid is the platform running out of patience and
 * sending SIGKILL — which is exactly what a stalled close would cause. A
 * half-open WebSocket to Neon, the case the pool's `error` listener exists for,
 * is a realistic way for that to happen. Better to abandon the connections and
 * exit 0 than to hang and be killed: Neon times abandoned connections out on
 * its side, which is the outcome we get anyway if we never close them.
 */
const DATABASE_CLOSE_TIMEOUT_MS = 2_000;

/**
 * Resolves when `work` settles or when the bound elapses, whichever is first,
 * and never rejects. Clears its timer on the happy path so it leaves nothing
 * holding the event loop open.
 */
function settleWithin(
  work: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    void work
      .catch(() => undefined)
      .then(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

interface SigtermHandlerOptions {
  readonly exit: (code: number) => void;
  readonly flush: (timeoutMs: number) => Promise<boolean>;
  readonly closeDatabase: () => Promise<void>;
  readonly log: (message: string) => void;
}

export function createSigtermHandler(
  options: SigtermHandlerOptions,
): () => void {
  return () => {
    options.log(
      "[server] SIGTERM received; flushing Sentry, closing the database pool, and exiting cleanly",
    );
    // Both run regardless of the other's outcome — a failed flush must not
    // strand connections, and a failed close must not lose the last events.
    // Both are also bounded, so neither can turn a graceful shutdown into a
    // SIGKILL. `allSettled` means neither rejection becomes unhandled.
    void Promise.allSettled([
      options.flush(SENTRY_FLUSH_TIMEOUT_MS),
      settleWithin(options.closeDatabase(), DATABASE_CLOSE_TIMEOUT_MS),
    ]).then(() => {
      options.exit(0);
    });
  };
}

/**
 * Guard against duplicate listeners across module re-evaluation (Vite dev
 * SSR reloads re-run entry.server, but the process object persists).
 */
const REGISTERED_FLAG = Symbol.for(
  "beauty-co-ai-ad-generator.gracefulShutdownRegistered",
);

export function registerGracefulShutdown(): void {
  if (Reflect.get(globalThis, REGISTERED_FLAG) === true) {
    return;
  }
  Reflect.set(globalThis, REGISTERED_FLAG, true);

  process.once(
    "SIGTERM",
    createSigtermHandler({
      exit: (code) => process.exit(code),
      // Imported lazily so importing this module (e.g. from tests) does not
      // pull in the Sentry server SDK and its OpenTelemetry dependency tree.
      flush: async (timeoutMs) => {
        const Sentry = await import("@sentry/react-router");
        return Sentry.flush(timeoutMs);
      },
      // Also lazy, and for a second reason: importing the database client
      // never opens a pool, and closing one that was never opened is a no-op,
      // so a server that shuts down without having queried does no database
      // work here at all. Since the auth wall imports the client statically,
      // the bundler now reports this dynamic import as ineffective for
      // chunking — which it is. Keep it anyway: what it still buys is that
      // importing *this* module, from a test or a script, does not pull in the
      // Neon driver.
      closeDatabase: async () => {
        const { closeDatabase } = await import("~/lib/db/client.server");
        await closeDatabase();
      },
      log: (message) => console.log(message),
    }),
  );
}
