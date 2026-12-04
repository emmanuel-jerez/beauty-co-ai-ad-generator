import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import * as Redacted from "effect/Redacted";

import { getServerEnv } from "~/lib/env/env.server";
import { logFailure } from "~/lib/observability/failure-log.server";

import {
  assertDeploymentDatabaseAllowed,
  getDeploymentEnvironment,
  getExpectedProductionHost,
} from "./deployment-database.server";
import * as schema from "./schema";

/**
 * Server-only Drizzle client.
 *
 * One transaction-capable driver, used everywhere (invariant 12 in
 * docs/AGENTS.md). Neon also ships an HTTP driver that is a round trip faster
 * for single statements, and this repository deliberately does not use it: it
 * cannot open a transaction, and the two things Phase 1 exists to make
 * possible — committing a business write together with its outbox event, and
 * claiming outbox rows with `SELECT … FOR UPDATE SKIP LOCKED` — are both
 * transactions. A second driver would also mean a rule about which module may
 * use which one, and rules like that are broken quietly.
 *
 * The pool speaks Neon's WebSocket protocol. Node 22 and later expose
 * `WebSocket` globally, which the driver picks up on its own, so no `ws`
 * package and no `neonConfig` setup is needed here.
 *
 * Do NOT import this file from client code. Vite's `.server.ts` suffix keeps
 * it out of the client bundle, and `local/server-only-db-imports` (see
 * eslint-rules/) fails the lint when a non-server module reaches for it.
 */

export type Database = NeonDatabase<typeof schema>;

/**
 * The handle a `db.transaction()` callback receives.
 *
 * Derived from the client rather than written out, so it cannot drift, and
 * exported because it is what enforces invariant 9 at compile time: a helper
 * that must run inside a transaction — `enqueueOutboxEvent`, an audit write
 * that has to land with its business write — takes this type, and a plain
 * `Database` is not assignable to it. "Committed together" stops being a
 * convention someone has to remember and becomes a type error when it is
 * forgotten.
 */
export type DatabaseTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

/**
 * Anything that can execute a write: the pool or a transaction on it.
 *
 * For the writes that are *allowed* either way. An audit record of an action
 * with no business write of its own — a sign-in, an export download — has
 * nothing to commit atomically with, so demanding a transaction would only make
 * callers open an empty one.
 */
export type DatabaseWriter = Database | DatabaseTransaction;

type Connection = {
  readonly pool: Pool;
  readonly db: Database;
};

/**
 * Small on purpose. The workspace is ~10 employees with ~3 working at once
 * (product brief §1), and every Vercel function instance holds its own pool,
 * so the number that matters to Neon is this one multiplied by however many
 * instances are warm. Five leaves room for a burst without a single instance
 * being able to monopolize the database's connection budget.
 */
const MAX_POOL_CONNECTIONS = 5;

/** Fail a stuck connect instead of holding a request open indefinitely. */
const CONNECTION_TIMEOUT_MS = 10_000;

/** Long enough to be reused across a page's queries, short enough to release. */
const IDLE_TIMEOUT_MS = 30_000;

/**
 * Created on first use rather than at import, matching `getServerEnv()`:
 * importing this module — from a test, a script, or a route that never
 * queries — must not require `DATABASE_URL` to be present or open a socket.
 *
 * In `pnpm dev`, editing a server module makes Vite re-evaluate it, which
 * resets this variable and orphans the previous pool. Its idle connections
 * close themselves after `IDLE_TIMEOUT_MS`, so the effect is a handful of
 * short-lived sockets during development and nothing in production, where
 * modules are evaluated once per instance.
 */
let connection: Connection | undefined;

function openConnection(): Connection {
  // The one place the connection string exists as a string. Everywhere else it
  // is a `Redacted`, so a credential cannot reach a log line, a Sentry event,
  // or a test snapshot by being interpolated into one.
  const connectionString: string = Redacted.value(getServerEnv().DATABASE_URL);

  // Before the socket, not after: a deployment that is not production may not
  // open a connection to production's database at all, so the refusal belongs
  // ahead of the pool rather than in front of each query. Only the host is
  // handed over, so the guard cannot put the credential in a message.
  assertDeploymentDatabaseAllowed({
    deploymentEnvironment: getDeploymentEnvironment(),
    databaseHost: new URL(connectionString).hostname,
    readExpectedProductionHost: getExpectedProductionHost,
  });

  const pool = new Pool({
    connectionString,
    max: MAX_POOL_CONNECTIONS,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
  });

  // An idle pooled connection that dies — Neon restarting, a network blip —
  // emits `error` on the pool. Without a listener that is an unhandled 'error'
  // event, which takes the whole server process down for something the next
  // query would have transparently retried by opening a fresh connection.
  //
  // The error comes from the driver, which is the one thrower here that can be
  // holding the connection string above, so it is read rather than serialized.
  pool.on("error", (error: Error) => {
    logFailure({ scope: "db", summary: "idle pool connection error", error });
  });

  return { pool, db: drizzle(pool, { schema }) };
}

export function getDatabase(): Database {
  connection ??= openConnection();
  return connection.db;
}

/**
 * Release every pooled connection. Called from the SIGTERM handler so a
 * scaled-down instance hands its connections back instead of leaving Neon to
 * time them out, and from database tests and operational scripts so the
 * process can exit on its own.
 *
 * A no-op when nothing ever queried, and safe to call twice.
 */
export async function closeDatabase(): Promise<void> {
  const open = connection;
  if (open === undefined) {
    return;
  }
  connection = undefined;
  await open.pool.end();
}
