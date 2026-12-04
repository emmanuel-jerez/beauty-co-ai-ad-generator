import type * as Redacted from "effect/Redacted";

/**
 * The server env as the application holds it: the connection string redacted,
 * the reporting DSN plain because it is not a credential.
 *
 * `effect` is imported for a type only, so nothing here can put an Effect
 * runtime into a bundle that reaches a browser.
 */
export interface ServerEnv {
  readonly DATABASE_URL: Redacted.Redacted<string>;
  readonly SENTRY_DSN: string | undefined;
}
