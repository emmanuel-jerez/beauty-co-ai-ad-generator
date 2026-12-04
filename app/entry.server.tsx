import * as Sentry from "@sentry/react-router";
import { PassThrough } from "node:stream";

import type { AppLoadContext, EntryContext } from "react-router";
import { createReadableStreamFromReadable } from "@react-router/node";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import type { RenderToPipeableStreamOptions } from "react-dom/server";
import { renderToPipeableStream } from "react-dom/server";

import { registerGracefulShutdown } from "~/lib/observability/graceful-shutdown.server";

registerGracefulShutdown();

// Mirrors the enablement gate in instrument.server.mjs: reporting exists
// only on production deployments that carry a DSN.
const isSentryReportingEnabled =
  process.env["VERCEL_ENV"] === "production" &&
  (process.env["SENTRY_DSN"] ?? "").trim() !== "";

export const handleError = Sentry.createSentryHandleError({
  // Console-log loader/action errors wherever Sentry itself is off (dev,
  // CI, preview deployments, production without a DSN) so failures still
  // reach the function logs; stay quiet when Sentry reports them, to avoid
  // logging every error twice.
  logErrors: !isSentryReportingEnabled,
});

export const streamTimeout = 5_000;

async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext,
): Promise<Response> {
  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  return new Promise<Response>((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get("user-agent");

    // Ensure requests from bots and SPA Mode renders wait for all content to
    // load before responding.
    // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode
        ? "onAllReady"
        : "onShellReady";

    // Abort the rendering stream after the `streamTimeout` so it has time to
    // flush down the rejected boundaries.
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} />,
      {
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough({
            final(callback) {
              // Clear the timeout to prevent retaining the closure and
              // leaking memory.
              clearTimeout(timeoutId);
              timeoutId = undefined;
              callback();
            },
          });
          const stream = createReadableStreamFromReadable(body);

          responseHeaders.set("Content-Type", "text/html");

          pipe(Sentry.getMetaTagTransformer(body));

          resolve(
            new Response(stream, {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          // Log streaming rendering errors from inside the shell. Errors
          // during initial shell rendering reject above and are logged by
          // handleDocumentRequest instead.
          if (shellRendered) {
            console.error(error);
          }
        },
      },
    );
  });
}

export default Sentry.wrapSentryHandleRequest(handleRequest);
export const unstable_instrumentations = [
  Sentry.createSentryServerInstrumentation(),
];
