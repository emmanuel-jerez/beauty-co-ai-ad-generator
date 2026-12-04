// Sentry server-side boot instrumentation. Loaded via NODE_OPTIONS
// `--import` before any application module, so it cannot import from the
// app bundle: configuration comes straight from process.env, and the
// traces-sample-rate parser is deliberately duplicated from vite.config.ts.
//
// The DSN lives in Vercel env vars and BWS, never in repository files — see
// docs/secrets.md. Reporting is enabled only on production deployments that
// actually carry a DSN; local dev, CI, and previews run with Sentry off.
import * as Sentry from "@sentry/react-router";
import process from "node:process";

const DEFAULT_SENTRY_TRACES_SAMPLE_RATE = 0.2;

const dsn =
  process.env.SENTRY_DSN === undefined || process.env.SENTRY_DSN.trim() === ""
    ? undefined
    : process.env.SENTRY_DSN;
const isSentryEnabled =
  process.env.VERCEL_ENV === "production" && dsn !== undefined;
const tracesSampleRate = readSentryTracesSampleRate(
  process.env.SENTRY_TRACES_SAMPLE_RATE,
);

function readSentryTracesSampleRate(value) {
  if (value === undefined || value.trim() === "") {
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_SENTRY_TRACES_SAMPLE_RATE;
  }

  return parsed;
}

Sentry.init({
  enabled: isSentryEnabled,
  ...(dsn === undefined ? {} : { dsn }),
  environment: "production",

  // Never attach request headers, cookies, or IPs to events.
  sendDefaultPii: false,

  enableLogs: true,
  tracesSampleRate,

  beforeSend(event) {
    // Filter route not-found noise by its explicit exception type only.
    // Never match on a "404" message substring: this product's server work
    // is calls to external providers (OpenAI, Blob, Sandbox), whose real
    // failures routinely carry "404" in the message and must be reported.
    if (event.exception) {
      const error = event.exception.values?.[0];
      if (error?.type === "NotFoundException") {
        return null;
      }
    }
    return event;
  },
});
