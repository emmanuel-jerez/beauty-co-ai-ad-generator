import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";

import {
  captureClientException,
  initializeClientSentry,
  installPreInitializationErrorHandlers,
} from "~/lib/observability/sentry";

const removePreInitializationErrorHandlers =
  installPreInitializationErrorHandlers({
    addErrorListener: (listener) => window.addEventListener("error", listener),
    addRejectionListener: (listener) =>
      window.addEventListener("unhandledrejection", listener),
    captureException: captureClientException,
    removeErrorListener: (listener) =>
      window.removeEventListener("error", listener),
    removeRejectionListener: (listener) =>
      window.removeEventListener("unhandledrejection", listener),
  });

void initializeClientSentry().then(
  removePreInitializationErrorHandlers,
  removePreInitializationErrorHandlers,
);

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>,
  );
});
