/**
 * Proof that the preview deployment this pipeline built wrote to the Neon
 * branch this pipeline chose for it.
 *
 * `deploy-preview` passes the resolved connection string to one deployment with
 * `vercel deploy -e DATABASE_URL=…`, and whether a per-deployment value outranks
 * a project-level Vercel row of the same name is undocumented — neither Vercel's
 * CLI reference nor its REST API says what happens on a collision. Today both
 * name the same branch, so preview lands correctly either way and nothing is
 * wrong. What is missing is any signal at all: an `-e` that is silently ignored
 * looks exactly like one that works, so the day someone re-scopes that row, or
 * the Neon integration re-syncs it, the pipeline would carry on green while
 * preview quietly moved. This module is what turns that into a red job.
 *
 * How it proves it, in two halves that bracket the smoke:
 *
 * - `preview-write-marker` runs after `preview-migration` and before
 *   `preview-smoke`. It stamps the smoke user's `users.updated_at` with
 *   `PREVIEW_WRITE_MARKER`, a fixed, obviously-synthetic date in the past.
 * - `preview-write-proof` runs after the smoke. The row's `updated_at` must no
 *   longer be that marker. If it is, the sign-in the smoke just performed wrote
 *   somewhere other than the branch the resolver returned.
 *
 * Why the marker is needed at all, and this is the part that is easy to get
 * wrong: the sign-in does **not** write on every run. `reconcileStoredUser`
 * refreshes `updated_at` whenever it runs — Drizzle applies the column's
 * `$onUpdate` to the `onConflictDoUpdate` path, confirmed by generating the SQL
 * — but `requireAccess` only calls it when `identitySyncReason` says the row is
 * absent or older than `IDENTITY_REFRESH_INTERVAL_MS`, which is a day. Two
 * merges in one day would therefore leave the second pipeline's sign-in as a
 * pure read, and a check that asked "is this row recent?" would pass on
 * yesterday's evidence. Stamping the row stale first is what makes the write
 * this pipeline's own: the app's own refresh rule then guarantees it, and the
 * assertion is an exact comparison against a value this pipeline planted rather
 * than a guess at a tolerable age.
 *
 * Because the marker job gates the smoke, the proof job can never run against a
 * branch nobody stamped — there is no bootstrap case and no state carried
 * between pipelines.
 *
 * Safety posture, in order of enforcement:
 *
 * - Every refusal is the resolver's (`scripts/preview-database.ts`): a push
 *   pipeline on protected `main` only, both Neon branch ids pinned and distinct,
 *   and a branch Neon describes as production's refused before its connection
 *   string exists. This module adds no authority of its own — it writes only to
 *   what that resolver returned, and it never holds a string the resolver
 *   refused to produce.
 * - The write is one column of one row, selected by the smoke user's own email,
 *   and it refuses to continue if more than one row matched — a second row means
 *   this is not the schema this code thinks it is.
 * - The connection string stays in-process and is never logged; driver errors
 *   are redacted before they propagate, because `pg` messages can embed the
 *   address they failed against.
 * - It says where the write did land, never where it did not. A red here means
 *   "not this branch" and names the Vercel row to go and look at; it cannot name
 *   the database the deployment actually used, and it never acquires a
 *   credential that would let it.
 */

import { assertCiVariablesPresent } from "./main-pipeline-gate";
import { property } from "./neon-api";
import {
  assertPreviewDatabaseAllowed,
  buildPreviewDatabaseContext,
  redactPreviewDatabaseSecrets,
  resolvePreviewDatabaseUrl,
  type PreviewDatabaseContext,
} from "./preview-database";

/** Names this module in every refusal the shared gate raises. */
const PROOF_ACTION = "the preview write proof";

/**
 * The stamp the marker writes and the proof expects to be gone.
 *
 * A fixed constant rather than a per-pipeline value, so the two jobs need no
 * artifact between them and the comparison stays an equality rather than a
 * tolerance. Deliberately far in the past and obviously synthetic: it has to
 * read as stale to `identitySyncReason` no matter when the pipeline runs, and a
 * person who finds it while looking at preview data should recognize it as this
 * pipeline's marker rather than as a real write.
 */
export const PREVIEW_WRITE_MARKER = "2000-01-01T00:00:00.000Z";

export interface PreviewWriteProofContext extends PreviewDatabaseContext {
  /**
   * `E2E_CLERK_USER_EMAIL` — the smoke user whose sign-in is the write being
   * traced. Already a protected CI/CD variable, consumed by `preview-smoke`.
   */
  smokeUserEmail: string | undefined;
}

/** One parameterized statement, so the SQL stays here and stays asserted. */
export interface PreviewWriteStatement {
  readonly text: string;
  readonly values: readonly string[];
}

export interface PreviewWriteQueryResult {
  /** Rows the statement affected, for the marker's single-row requirement. */
  readonly rowCount: number;
  /** Rows the statement returned, unvalidated. */
  readonly rows: readonly unknown[];
}

export interface PreviewWriteProofDependencies {
  fetchImpl: typeof fetch;
  /** Runs one statement against the URI the resolver returned. */
  query: (
    databaseUrl: string,
    statement: PreviewWriteStatement,
  ) => Promise<PreviewWriteQueryResult>;
  log: (message: string) => void;
}

/** Reads this module's signals out of a process environment. */
export function buildPreviewWriteProofContext(
  env: Record<string, string | undefined>,
): PreviewWriteProofContext {
  return {
    ...buildPreviewDatabaseContext(env),
    smokeUserEmail: env["E2E_CLERK_USER_EMAIL"],
  };
}

/**
 * Stamps the smoke user's row stale, so the sign-in `preview-smoke` is about to
 * perform has to rewrite it — on whichever database the deployment actually
 * reaches.
 */
export async function markPreviewWrite(
  context: PreviewWriteProofContext,
  dependencies: PreviewWriteProofDependencies,
): Promise<void> {
  const { databaseUrl, email } = await prepare(context, dependencies);

  const result = await runStatement(
    context,
    dependencies,
    databaseUrl,
    markerStatement(email),
  );

  // `uq_users_email` makes two matches impossible, so a second row means this is
  // not the database this code thinks it is — and the proof after the smoke
  // could not say which of them the sign-in wrote. Refuse rather than report
  // success. The count is the statement's own, so the write has already
  // committed by the time it is read; the message says so rather than claiming a
  // rollback that did not happen.
  if (result.rowCount > 1) {
    throw new Error(
      `Refusing ${PROOF_ACTION}: ${String(result.rowCount)} users rows on the preview branch share the smoke user's email, which uq_users_email should make impossible, so this is not the schema this code expects. The statement had already committed when the count came back, so all of them now carry the marker.`,
    );
  }

  if (result.rowCount === 0) {
    // Nothing to stamp, and nothing wrong: the sign-in then takes the "absent"
    // path, which has to insert a row for the page to render at all. The proof
    // asks the same question either way — is the row here now?
    dependencies.log(
      `[preview-write-marker] No users row for the smoke user on this branch yet, so there was nothing to stamp. The sign-in has to insert one, which is the same proof.`,
    );
    return;
  }

  dependencies.log(
    `[preview-write-marker] Stamped the smoke user's row stale (updated_at = ${PREVIEW_WRITE_MARKER}). The smoke's sign-in must rewrite it on this branch, or preview-write-proof goes red.`,
  );
}

/**
 * Fails unless the marker is gone — that is, unless the sign-in the smoke
 * performed reached the branch the resolver returned.
 */
export async function assertPreviewWriteLanded(
  context: PreviewWriteProofContext,
  dependencies: PreviewWriteProofDependencies,
): Promise<void> {
  const { databaseUrl, email } = await prepare(context, dependencies);

  const result = await runStatement(
    context,
    dependencies,
    databaseUrl,
    proofStatement(email),
  );

  if (result.rows.length === 0) {
    throw new Error(
      `${PROOF_FAILURE_HEADLINE} There is no users row for the smoke user on that branch at all, so the sign-in's insert landed elsewhere. ${PROOF_FAILURE_GUIDANCE}`,
    );
  }

  const row = parseProofRow(result.rows[0]);
  if (row === undefined) {
    throw new Error(
      `Refusing ${PROOF_ACTION}: the preview branch returned a row this code cannot read, so it can neither confirm nor deny where the sign-in's write landed.`,
    );
  }

  if (!row.overwritten) {
    throw new Error(
      `${PROOF_FAILURE_HEADLINE} The marker preview-write-marker stamped is still there (updated_at is unchanged at ${row.updatedAt}), so the sign-in did not write to that branch. ${PROOF_FAILURE_GUIDANCE}`,
    );
  }

  dependencies.log(
    `[preview-write-proof] Success: the smoke's sign-in replaced the marker on the resolved branch (updated_at is now ${row.updatedAt}), so the connection string deploy-preview passed to the deployment is the one the deployment used.`,
  );
}

/** Opens with the same sentence whichever way the evidence is missing. */
const PROOF_FAILURE_HEADLINE =
  "The preview deployment this pipeline built did not write to the Neon branch deploy-preview resolved for it.";

/**
 * Both failures need the same three things said: where to look, why a retry is
 * not the answer, and the one innocent explanation that produces this red.
 */
const PROOF_FAILURE_GUIDANCE =
  "preview-smoke signed in successfully, so the deployment reached some other database: the most likely cause is that the -e DATABASE_URL deploy-preview passed no longer outranks the Vercel project's Preview-scoped DATABASE_URL row — check that row first (README § Delivery). Retrying this job alone cannot help, because the evidence is written during the smoke; re-run preview-write-marker, preview-smoke, and this job in that order to repeat the measurement. Two innocent causes look identical. The sign-in's Clerk profile read is best-effort by design (app/lib/auth/access-scopes.server.ts serves the stored row when it fails), so a Clerk Backend API failure during the smoke leaves the marker in place too. And E2E_CLERK_USER_EMAIL selects the row here while Clerk's own primary address is what the sign-in writes, so the two drifting apart produces this same red — worth a glance alongside that Vercel row rather than after it.";

interface PreviewWriteProofRow {
  /** True when `updated_at` is later than the marker. */
  readonly overwritten: boolean;
  /** The stored timestamp, rendered by Postgres, for the log line. */
  readonly updatedAt: string;
}

/**
 * The gate, then the variable, then the resolution — in that order, so a person
 * running this on a laptop is told it is pipeline-only before being told which
 * CI/CD variable they are missing.
 */
async function prepare(
  context: PreviewWriteProofContext,
  dependencies: PreviewWriteProofDependencies,
): Promise<{ databaseUrl: string; email: string }> {
  assertPreviewDatabaseAllowed(context);
  assertCiVariablesPresent(PROOF_ACTION, [
    ["E2E_CLERK_USER_EMAIL", context.smokeUserEmail],
  ]);
  const email = (context.smokeUserEmail ?? "").trim();

  const databaseUrl = await resolvePreviewDatabaseUrl(context, {
    fetchImpl: dependencies.fetchImpl,
    log: dependencies.log,
  });

  return { databaseUrl, email };
}

/** Runs one statement and keeps the driver's message from carrying the URI. */
async function runStatement(
  context: PreviewWriteProofContext,
  dependencies: PreviewWriteProofDependencies,
  databaseUrl: string,
  statement: PreviewWriteStatement,
): Promise<PreviewWriteQueryResult> {
  try {
    return await dependencies.query(databaseUrl, statement);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // `pg` errors can embed the address they failed against, and the connection
    // URI carries a credential. The unredacted original rides along as `cause`
    // for a debugger; the CLI prints only this top-level message.
    throw new Error(
      `Refusing ${PROOF_ACTION}: the preview branch rejected the statement. ${redactPreviewDatabaseSecrets(message, context, databaseUrl)}`,
      { cause: error },
    );
  }
}

/**
 * `lower(btrim(…))` because `users_email_check` stores the column that way, so
 * an operator who set the CI/CD variable with a capital or a stray space still
 * matches the row the application wrote.
 */
/**
 * The two statements below share a row-selection predicate, and that sharing is
 * load-bearing rather than incidental: "nothing to stamp is benign" holds only
 * because the proof looks at the same row set the marker did. Today each
 * statement's text is pinned by its own string-equality test, so editing one
 * predicate fails only its own assertion and the pair can drift apart while
 * both tests stay green. A `*.db.test.ts` exercising the two against a real
 * Postgres would hold the pairing itself, and would make repeatable the one-off
 * secret-runner run that first proved this mechanism.
 */
function markerStatement(email: string): PreviewWriteStatement {
  return {
    text: `update users set updated_at = $2::timestamptz where email = lower(btrim($1))`,
    values: [email, PREVIEW_WRITE_MARKER],
  };
}

/**
 * Postgres does the comparison, not JavaScript: the column is `timestamptz` and
 * the marker is an instant, so parsing either into a `Date` here would only add
 * a way to be wrong about a timezone.
 */
function proofStatement(email: string): PreviewWriteStatement {
  return {
    text: `select (updated_at > $2::timestamptz) as overwritten, updated_at::text as updated_at from users where email = lower(btrim($1))`,
    values: [email, PREVIEW_WRITE_MARKER],
  };
}

function parseProofRow(row: unknown): PreviewWriteProofRow | undefined {
  const overwritten: unknown = property(row, "overwritten");
  const updatedAt: unknown = property(row, "updated_at");
  return typeof overwritten === "boolean" &&
    typeof updatedAt === "string" &&
    updatedAt !== ""
    ? { overwritten, updatedAt }
    : undefined;
}
