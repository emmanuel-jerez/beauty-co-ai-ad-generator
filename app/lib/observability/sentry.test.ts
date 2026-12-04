import type { ErrorEvent, EventHint } from "@sentry/react-router";
import type { Mock } from "vitest";
import { describe, expect, it, vi } from "vitest";

import {
  createClientSentryReporter,
  installPreInitializationErrorHandlers,
  isAbortedNavigationError,
} from "./sentry";

type SentryClientModule = Pick<
  typeof import("@sentry/react-router"),
  "captureException" | "init" | "reactRouterTracingIntegration"
>;

const TEST_DSN = "https://key@o0.ingest.us.sentry.io/1";

// The browser reports a cancelled fetch as a DOMException, which jsdom does
// not always expose, so the shape the predicate cares about is built directly.
function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

type SentryClientModuleMock = {
  [Key in keyof SentryClientModule]: Mock<SentryClientModule[Key]>;
};

function createSentryClientModule(): Promise<SentryClientModuleMock> {
  return Promise.resolve({
    captureException: vi.fn<SentryClientModule["captureException"]>(),
    init: vi.fn<SentryClientModule["init"]>(),
    reactRouterTracingIntegration:
      vi.fn<SentryClientModule["reactRouterTracingIntegration"]>(),
  });
}

describe("createClientSentryReporter", () => {
  it("does not load the SDK when browser reporting is disabled", async () => {
    const loadSentry = vi.fn(createSentryClientModule);
    const reporter = createClientSentryReporter({
      dsn: TEST_DSN,
      enabled: false,
      isBrowser: true,
      loadSentry,
      tracesSampleRate: 0.2,
    });

    await reporter.initialize();
    reporter.captureException(new Error("disabled"));

    expect(loadSentry).not.toHaveBeenCalled();
  });

  it("does not load the SDK when no DSN is configured", async () => {
    const loadSentry = vi.fn(createSentryClientModule);
    const reporter = createClientSentryReporter({
      dsn: null,
      enabled: true,
      isBrowser: true,
      loadSentry,
      tracesSampleRate: 0.2,
    });

    await reporter.initialize();
    reporter.captureException(new Error("no dsn"));

    expect(loadSentry).not.toHaveBeenCalled();
  });

  it("initializes the enabled SDK exactly once", async () => {
    const sentry = await createSentryClientModule();
    const loadSentry = vi.fn<() => Promise<SentryClientModule>>(() =>
      Promise.resolve(sentry),
    );
    const reporter = createClientSentryReporter({
      dsn: TEST_DSN,
      enabled: true,
      isBrowser: true,
      loadSentry,
      tracesSampleRate: 0.2,
    });

    await Promise.all([reporter.initialize(), reporter.initialize()]);

    expect(loadSentry).toHaveBeenCalledTimes(1);
    expect(sentry.reactRouterTracingIntegration).toHaveBeenCalledTimes(1);
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(sentry.init.mock.calls[0]?.[0]?.dsn).toBe(TEST_DSN);
  });

  it("captures errors reported before asynchronous initialization completes", async () => {
    let resolveSentry: ((sentry: SentryClientModule) => void) | undefined;
    const sentry = await createSentryClientModule();
    const loadSentry = vi.fn(
      () =>
        new Promise<SentryClientModule>((resolve) => {
          resolveSentry = resolve;
        }),
    );
    const reporter = createClientSentryReporter({
      dsn: TEST_DSN,
      enabled: true,
      isBrowser: true,
      loadSentry,
      tracesSampleRate: 0.2,
    });
    const error = new Error("before initialization");

    const initialization = reporter.initialize();
    reporter.captureException(error);
    resolveSentry?.(sentry);

    await initialization;
    await Promise.resolve();

    expect(sentry.captureException).toHaveBeenCalledWith(error);
  });

  it("forwards global errors and rejections until initialization finishes", () => {
    let errorListener:
      | ((event: { readonly error: unknown; readonly message: string }) => void)
      | undefined;
    let rejectionListener:
      ((event: { readonly reason: unknown }) => void) | undefined;
    const captureException = vi.fn();
    const originalError = new Error("early error");

    const removeHandlers = installPreInitializationErrorHandlers({
      addErrorListener: (listener) => {
        errorListener = listener;
      },
      addRejectionListener: (listener) => {
        rejectionListener = listener;
      },
      captureException,
      removeErrorListener: (listener) => {
        if (listener === errorListener) {
          errorListener = undefined;
        }
      },
      removeRejectionListener: (listener) => {
        if (listener === rejectionListener) {
          rejectionListener = undefined;
        }
      },
    });

    errorListener?.({ error: originalError, message: "ignored" });
    rejectionListener?.({ reason: "early rejection" });
    removeHandlers();

    expect(captureException).toHaveBeenNthCalledWith(1, originalError);
    expect(captureException).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        cause: "early rejection",
        message: "Unhandled promise rejection",
      }),
    );
    expect(errorListener).toBeUndefined();
    expect(rejectionListener).toBeUndefined();
  });

  it("never reports an interrupted navigation", async () => {
    const sentry = await createSentryClientModule();
    const reporter = createClientSentryReporter({
      dsn: TEST_DSN,
      enabled: true,
      isBrowser: true,
      loadSentry: () => Promise.resolve(sentry),
      tracesSampleRate: 0.2,
    });

    reporter.captureException(
      createAbortError("signal is aborted without reason"),
    );
    await reporter.initialize();
    await Promise.resolve();

    expect(sentry.captureException).not.toHaveBeenCalled();
  });

  it("discards aborted navigations caught by Sentry's own global handlers", async () => {
    const sentry = await createSentryClientModule();
    const reporter = createClientSentryReporter({
      dsn: TEST_DSN,
      enabled: true,
      isBrowser: true,
      loadSentry: () => Promise.resolve(sentry),
      tracesSampleRate: 0.2,
    });

    await reporter.initialize();

    const beforeSend = sentry.init.mock.calls[0]?.[0]?.beforeSend;
    if (beforeSend === undefined) {
      throw new Error("Sentry.init was called without a beforeSend hook.");
    }

    const event: ErrorEvent = { type: undefined };
    const abortHint: EventHint = {
      originalException: createAbortError("The user aborted a request."),
    };
    const realFailureHint: EventHint = {
      originalException: new TypeError("Cannot read properties of undefined"),
    };

    expect(beforeSend(event, abortHint)).toBeNull();
    expect(beforeSend(event, realFailureHint)).toBe(event);
  });
});

describe("isAbortedNavigationError", () => {
  it("recognizes the abort shapes production actually reports", () => {
    expect(
      isAbortedNavigationError(
        createAbortError("signal is aborted without reason"),
      ),
    ).toBe(true);
    expect(
      isAbortedNavigationError(createAbortError("The user aborted a request.")),
    ).toBe(true);
    // Some layers rethrow the abort as a plain Error whose message keeps the
    // original name as a prefix.
    expect(
      isAbortedNavigationError(
        new Error("AbortError: The user aborted a request."),
      ),
    ).toBe(true);
    // A rejection reason that is not an Error reaches the reporter wrapped,
    // with the abort preserved as the cause.
    expect(
      isAbortedNavigationError(
        new Error("Unhandled promise rejection", {
          cause: createAbortError("signal is aborted without reason"),
        }),
      ),
    ).toBe(true);
  });

  it("still reports genuine failures", () => {
    expect(
      isAbortedNavigationError(
        new TypeError("Cannot read properties of undefined (reading 'search')"),
      ),
    ).toBe(false);
    // "abort" appearing in an unrelated message must not silence it.
    expect(
      isAbortedNavigationError(
        new Error("Generation run aborted by the operator"),
      ),
    ).toBe(false);
    expect(isAbortedNavigationError("signal is aborted without reason")).toBe(
      false,
    );
    expect(isAbortedNavigationError(null)).toBe(false);
    expect(isAbortedNavigationError(undefined)).toBe(false);
  });

  it("does not loop on a self-referential cause chain", () => {
    const looping = new Error("wrapper");
    looping.cause = looping;

    expect(isAbortedNavigationError(looping)).toBe(false);
  });
});
