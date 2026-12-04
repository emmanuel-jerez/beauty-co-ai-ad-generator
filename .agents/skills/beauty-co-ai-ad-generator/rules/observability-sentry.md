# Observability And Sentry

## Enablement Model

- Sentry reporting is enabled only on production Vercel deployments that
  carry a `SENTRY_DSN`; local dev, CI, and preview deployments run with the
  SDK disabled.
- The DSN and the source-map upload credentials (`SENTRY_AUTH_TOKEN`,
  `SENTRY_ORG`, `SENTRY_PROJECT`) come from the environment and live in
  Bitwarden Secrets Manager and Vercel env vars. Never hardcode them in
  repository files — see `docs/secrets.md`.

## Server Shape

- Server-side init lives in `instrument.server.mjs`, loaded through
  `NODE_OPTIONS='--import ./instrument.server.mjs'` by the `dev` and `start`
  scripts. It runs before the app bundle exists, so it reads `process.env`
  directly and must never import application modules.
- `app/entry.server.tsx` wires the request path: `wrapSentryHandleRequest`,
  `createSentryHandleError`, `getMetaTagTransformer`, and the server
  instrumentation export.
- SIGTERM flushes Sentry and exits 0 via
  `app/lib/observability/graceful-shutdown.server.ts`; without it Vercel
  records an error-level exit on every routine scale-down.

## Client Shape

- The browser SDK loads lazily through `app/lib/observability/sentry.ts`
  (`initializeClientSentry` / `captureClientException`); the SDK re-export is
  isolated in `sentry-sdk.client.ts` so the SDK stays out of the server
  bundle and loads only when reporting is enabled.
- Configuration reaches the client through build-time define globals
  (`__SENTRY_DSN__`, `__SENTRY_ENABLED__`, `__SENTRY_TRACES_SAMPLE_RATE__`).
  Any global added in `vite.config.ts` must also be defined in
  `vitest.render.config.ts`, or render tests fail at import.
- Aborted navigations are ordinary use, not faults:
  `isAbortedNavigationError` drops them at the app reporter and at the SDK's
  `beforeSend`. When a browser error seems missing from Sentry, check that
  predicate before concluding reporting is broken.
- `sendDefaultPii` stays false on both server and client.

## Log Content

- A `catch` that logs what it caught through `console` goes through `logFailure`
  in `app/lib/observability/failure-log.server.ts`, with an authored scope and
  an authored summary. It reads exactly one string off the caught value — the
  error's message, truncated — so a stack trace, a `cause`, or a property the
  thrower attached cannot reach the log.
- Do not hand a caught value to `console.error(prefix, error)`, and do not add
  a second reader beside that one. The throwers on these paths include a
  Postgres driver holding the connection string it dialed and a Blob client
  holding the URL it signed, so keeping the log safe one thrower at a time is
  not something this repository can enforce.
- Inside an Effect program the logger is still `Effect.logError` and its
  siblings (see `rules/effect.md`); build the same one-string message there
  rather than reaching for `console`. One `console` site is knowingly outside
  this: `app/lib/auth/access-scopes.server.ts` logs a caught Clerk error whole
  at warning severity, because the request it belongs to still succeeded, and
  the reader writes errors only. Moving it needs that severity decision first.

## Server-Timing

- Time real loader/action steps with `timeServerStep` and surface them with
  `serverTimingHeaders` from `app/lib/routing/server-timing.server.ts`.
- Routes that must not be cached return headers through
  `privateNoStoreHeaders`, which preserves `Server-Timing` while enforcing
  `Cache-Control: private, no-store`.

## Correlation Discipline (forward contract)

- As integrations arrive (outbox dispatch, workflows, webhooks, OpenAI
  calls), every unit of external work carries a correlation identifier —
  workflow ID, outbox event ID, request ID — into Sentry context and logs,
  so a production error maps back to the business action that caused it.
  Build new integrations with that in mind rather than retrofitting it.
