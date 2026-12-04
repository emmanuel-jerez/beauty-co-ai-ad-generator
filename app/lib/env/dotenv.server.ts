import { config as loadDotenv } from "dotenv";

/**
 * Hydrate `process.env` from `.env` before anything reads it.
 *
 * Single local env file by design, and it may hold non-sensitive configuration
 * only — see `docs/secrets.md`. dotenv never overrides values already present in
 * `process.env`, so Vercel runtime envs and Bitwarden-injected values always
 * take precedence. A missing file is ignored, which is the normal case in CI and
 * on Vercel.
 *
 * `quiet: true` suppresses the informational tip dotenv (v17+) prints to the
 * console on every load, which otherwise noises up server startup, script
 * output, and test logs.
 *
 * Why a function rather than a module-scope call in the file that happened to
 * need it first: the load used to live in `env.server.ts`, which meant the
 * integration-owned readers (Clerk's keys, the cron secret, the Blob store's
 * credentials) saw a hydrated environment only in a process that had imported
 * `env.server.ts` for some other reason. Nothing enforced that, and nothing
 * would have failed loudly when it stopped being true — a variable set in `.env`
 * would simply have read as absent. `processConfigProvider()` in
 * `config-source.server.ts` calls this before reading `process.env`, so the
 * ordering is a property of the only path that reads the process environment
 * rather than of an import someone has to remember.
 */

let hydrated = false;

/**
 * Load `.env` once per process. Idempotent, and cheap after the first call:
 * a request-scoped reader such as the Blob credentials asks on every request,
 * and dotenv reads the file synchronously.
 */
export function ensureDotenvLoaded(): void {
  if (hydrated) return;
  hydrated = true;
  loadDotenv({ path: [".env"], quiet: true });
}
