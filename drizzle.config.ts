import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit configuration — migration generation and application.
 *
 * `DATABASE_URL` is read straight from the environment rather than through
 * `app/lib/env/env.server.ts`, and conditionally: `drizzle-kit generate`
 * derives SQL from the schema alone and opens no connection, so requiring a
 * connection string to write a migration file would be a papercut on every
 * schema change. The commands that do connect — `migrate`, `studio` — fail
 * with drizzle-kit's own missing-credentials error, which names the variable.
 *
 * Locally the value comes from Bitwarden — see docs/secrets.md, which says how
 * to get it into the environment on this machine, and which currently warns
 * that the value is the production database with no production data in it. The
 * gated GitLab migration stage (invariant 11 in docs/AGENTS.md) is what will
 * own production migrations once there is production data to protect.
 */
const databaseUrl = process.env["DATABASE_URL"];

export default defineConfig({
  schema: "./app/lib/db/schema.ts",
  out: "./app/lib/db/migrations",
  dialect: "postgresql",
  ...(databaseUrl === undefined ? {} : { dbCredentials: { url: databaseUrl } }),
  // Ask before running anything destructive, and print the SQL it is about to
  // run. Both matter most in the case this config cannot prevent: a human at a
  // terminal with a real connection string.
  strict: true,
  verbose: true,
});
