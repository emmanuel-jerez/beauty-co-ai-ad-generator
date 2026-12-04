type SentryClientModule = Pick<
  typeof import("./sentry-sdk.client"),
  "captureException" | "init" | "reactRouterTracingIntegration"
>;

interface ClientSentryReporterOptions {
  readonly dsn: string | null;
  readonly enabled: boolean;
  readonly isBrowser: boolean;
  readonly loadSentry: () => Promise<SentryClientModule>;
  readonly tracesSampleRate: number;
}

interface ClientSentryReporter {
  captureException(error: Error): void;
  initialize(): Promise<SentryClientModule | null>;
}

interface InitialErrorEvent {
  readonly error: unknown;
  readonly message: string;
}

interface InitialRejectionEvent {
  readonly reason: unknown;
}

interface PreInitializationErrorHandlersOptions {
  readonly addErrorListener: (
    listener: (event: InitialErrorEvent) => void,
  ) => void;
  readonly addRejectionListener: (
    listener: (event: InitialRejectionEvent) => void,
  ) => void;
  readonly captureException: (error: Error) => void;
  readonly removeErrorListener: (
    listener: (event: InitialErrorEvent) => void,
  ) => void;
  readonly removeRejectionListener: (
    listener: (event: InitialRejectionEvent) => void,
  ) => void;
}

// Interrupting an in-flight navigation is ordinary use, not a fault: React
// Router aborts the pending loader fetch as soon as the user clicks a second
// link or control before the first has finished, and the resulting AbortError
// arrives as an unhandled rejection. Reporting it buries real regressions
// under issues nobody can act on, so it is dropped at every point that would
// otherwise send it.
//
// Matching is deliberately narrow: only the two abort messages the platform
// actually produces, and an explicit `AbortError` name or message prefix. A
// request that failed for any other reason still reports.
const ABORT_MESSAGES: ReadonlySet<string> = new Set([
  "signal is aborted without reason",
  "the user aborted a request.",
]);

// `installPreInitializationErrorHandlers` wraps a non-Error rejection reason
// in an Error and keeps the original as `cause`, so the abort can sit a level
// or two below the value being reported.
const MAX_CAUSE_DEPTH = 5;

export function isAbortedNavigationError(value: unknown): boolean {
  let current: unknown = value;

  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return false;

    if ("name" in current && current.name === "AbortError") return true;

    if ("message" in current && typeof current.message === "string") {
      const message = current.message.trim().toLowerCase();
      if (message.startsWith("aborterror:") || ABORT_MESSAGES.has(message)) {
        return true;
      }
    }

    current = "cause" in current ? current.cause : undefined;
  }

  return false;
}

// Build-time globals injected by vite.config.ts for app builds and by
// vitest.render.config.ts for render tests; a global added to one config
// must be defined in the other, or render tests fail at import.
declare const __SENTRY_DSN__: string | null;
declare const __SENTRY_ENABLED__: boolean;
declare const __SENTRY_TRACES_SAMPLE_RATE__: number;

export function createClientSentryReporter(
  options: ClientSentryReporterOptions,
): ClientSentryReporter {
  let initialization: Promise<SentryClientModule | null> | undefined;

  function initialize(): Promise<SentryClientModule | null> {
    if (!options.enabled || !options.isBrowser || options.dsn === null) {
      return Promise.resolve(null);
    }
    const dsn = options.dsn;

    if (initialization === undefined) {
      initialization = options.loadSentry().then((Sentry) => {
        Sentry.init({
          dsn,
          environment: "production",
          sendDefaultPii: false,
          integrations: [Sentry.reactRouterTracingIntegration()],
          enableLogs: true,
          tracesSampleRate: options.tracesSampleRate,
          tracePropagationTargets: [/^\//],
          // Sentry installs its own global error and rejection handlers once
          // initialized, so those reports never pass through
          // `captureException` below and need the same guard here.
          beforeSend: (event, hint) =>
            isAbortedNavigationError(hint.originalException) ? null : event,
        });
        return Sentry;
      });
    }

    return initialization;
  }

  function captureException(error: Error): void {
    if (isAbortedNavigationError(error)) return;

    void initialize().then(
      (Sentry) => {
        Sentry?.captureException(error);
      },
      () => {},
    );
  }

  return { captureException, initialize };
}

function toError(value: unknown, fallbackMessage: string): Error {
  if (value instanceof Error) {
    return value;
  }

  return new Error(fallbackMessage, { cause: value });
}

export function installPreInitializationErrorHandlers(
  options: PreInitializationErrorHandlersOptions,
): () => void {
  const handleError = (event: InitialErrorEvent) => {
    options.captureException(toError(event.error, event.message));
  };
  const handleRejection = (event: InitialRejectionEvent) => {
    options.captureException(
      toError(event.reason, "Unhandled promise rejection"),
    );
  };

  options.addErrorListener(handleError);
  options.addRejectionListener(handleRejection);

  return () => {
    options.removeErrorListener(handleError);
    options.removeRejectionListener(handleRejection);
  };
}

const clientSentryReporter = createClientSentryReporter({
  dsn: __SENTRY_DSN__,
  enabled: __SENTRY_ENABLED__,
  isBrowser: typeof window !== "undefined",
  loadSentry: () => import("./sentry-sdk.client"),
  tracesSampleRate: __SENTRY_TRACES_SAMPLE_RATE__,
});

export function initializeClientSentry(): Promise<SentryClientModule | null> {
  return clientSentryReporter.initialize();
}

export function captureClientException(error: Error): void {
  clientSentryReporter.captureException(error);
}
