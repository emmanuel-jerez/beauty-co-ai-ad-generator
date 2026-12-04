import { Pool } from "@neondatabase/serverless";

/**
 * Clears leftovers from an aborted database-test run.
 *
 * Database tests share one development database, so they fence themselves
 * inside a reserved namespace: every identifier a db test writes starts with
 * `db_test`. Suites delete their own rows, but a run killed mid-test (Ctrl-C,
 * a crashed assertion process, a dropped connection) leaves its rows behind,
 * and the next run then fails on unique-constraint collisions that have
 * nothing to do with the code under test. Every run therefore starts by
 * sweeping the reserved namespace.
 *
 * The sweep must never touch anything outside it. Real rows carry Clerk's
 * identifiers, which start with `user_`, and product namespaces for actions and
 * event types, so no real row can match the prefix — that is the property the
 * whole scheme rests on. End-to-end tests get their own prefix (`e2e_`) when
 * their fixtures arrive, for the same reason: two suites sharing one namespace
 * would delete each other's rows.
 *
 * `audit_events` and `outbox_events` both have a natural date column, which
 * makes a reserved far-future range an alternative fence. It is not used: a
 * far-future `created_at` would have to be written explicitly by every suite,
 * and on `audit_events` the append-only CHECK requires `updated_at` to match
 * it, so the fence would be two columns a test has to remember. The prefix
 * already covers both tables through a NOT NULL column each.
 *
 * **Order matters.** `audit_events.actor_user_id` restricts deletes on `users`
 * (deleting a person must not delete the record of what they did), so history
 * is swept before the people in it. A sweep that ran the other way round would
 * fail on the foreign key and leave the namespace dirty. The same rule shapes
 * the middle of the sweep: `generation_sources` point at `assets`, and a
 * promoted `assets` row points at the `generation_outputs` and
 * `generation_output_files` it came from, so sources go first, then the asset
 * chain, then the rest of the generation domain.
 *
 * This module is side-effect free on import — it reads no environment and
 * opens no connection until `sweepDbTestLeftovers` is called — so
 * `scripts/check-db-test-entry-points.ts` can validate the target list against
 * `app/lib/db/schema.ts` without a database.
 */

/** The reserved identifier prefix. Suites build every identifier from it. */
export const DB_TEST_IDENTIFIER_PREFIX = "db_test";

/** `db_test`, with `_` escaped so it is a literal underscore to LIKE. */
const DB_TEST_PREFIX_PATTERN = "db\\_test%";

export type DbTestSweepTarget = {
  readonly table: string;
  readonly column: string;
};

/**
 * Declared as constants rather than spelled inline in the SQL below, so the
 * names the statements use are exactly the names the schema check validates.
 */
const USERS = "users";
const USERS_ID = "id";
const USERS_CLERK_ID = "clerk_user_id";
const ASSETS = "assets";
const ASSETS_ID = "id";
const ASSETS_CREATED_BY = "created_by_user_id";
const ASSET_DERIVATIVES = "asset_derivatives";
const ASSET_DERIVATIVES_ASSET = "asset_id";
const ASSET_IMAGE_REPRESENTATION_JOBS = "asset_image_representation_jobs";
const ASSET_IMAGE_REPRESENTATION_JOBS_ASSET = "asset_id";
const ASSET_IMAGE_REPRESENTATIONS = "asset_image_representations";
const ASSET_IMAGE_REPRESENTATIONS_ASSET = "asset_id";
const ASSET_RETRIEVAL_PROJECTIONS = "asset_retrieval_projections";
const ASSET_RETRIEVAL_PROJECTIONS_REPRESENTATION = "representation_id";
const ASSET_RETRIEVAL_PROJECTION_OPERATIONS =
  "asset_retrieval_projection_operations";
const ASSET_RETRIEVAL_PROJECTION_OPERATIONS_PROJECTION = "projection_id";
const AUDIT_EVENTS = "audit_events";
const AUDIT_EVENTS_ACTION = "action";
const AUDIT_EVENTS_ACTOR = "actor_user_id";
const BLOB_UPLOAD_INTENTS = "blob_upload_intents";
const BLOB_UPLOAD_INTENTS_ACTOR = "actor_user_id";
const OUTBOX_EVENTS = "outbox_events";
const OUTBOX_EVENTS_IDEMPOTENCY_KEY = "idempotency_key";
const CREATED_BY = "created_by_user_id";
const GENERATION_WORKFLOW = "generation_workflow_id";
const PRODUCTS = "products";
const AUDIENCES = "audiences";
const FUNNELS = "funnels";
const BRAND_RULES = "brand_rules";
const CLAIM_RULES = "claim_rules";
const PROMPT_TEMPLATES = "prompt_templates";
const PROMPT_TEMPLATES_ID = "id";
const PROMPT_VERSIONS = "prompt_versions";
const PROMPT_VERSIONS_TEMPLATE = "prompt_template_id";
const MODEL_ROUTES = "model_routes";
const MODEL_ROUTES_ID = "id";
const MODEL_ROUTE_VERSIONS = "model_route_versions";
const MODEL_ROUTE_VERSIONS_ROUTE = "model_route_id";
const GENERATION_POLICIES = "generation_policies";
const EXACT_COPY_COHORTS = "exact_copy_cohorts";
const GENERATION_WORKFLOWS = "generation_workflows";
const GENERATION_WORKFLOW_LAUNCH_EVENT = "launch_outbox_event_id";
const GENERATION_SOURCES = "generation_sources";
const GENERATION_ATTEMPTS = "generation_attempts";
const GENERATION_ATTEMPTS_PARENT = "parent_attempt_id";
const GENERATION_FINGERPRINTS = "generation_fingerprints";
const GENERATION_NOVELTY_RESERVATIONS = "generation_novelty_reservations";
const GENERATION_NOVELTY_DECISIONS = "generation_novelty_decisions";
const GENERATION_OUTPUTS = "generation_outputs";
const GENERATION_OUTPUTS_PARENT = "parent_output_id";
const GENERATION_OUTPUT_FILE_WRITE_INTENTS =
  "generation_output_file_write_intents";
const GENERATION_OUTPUT_FILES = "generation_output_files";
const GENERATION_EXACT_COPY_HASHES = "generation_exact_copy_hashes";
const GENERATION_EXACT_COPY_HASHES_OUTPUT = "generation_output_id";
const GENERATION_PROVIDER_OPERATIONS = "generation_provider_operations";
const APPROVALS = "approvals";
const GENERATION_CONCEPT_COOLDOWNS = "generation_concept_cooldowns";
const GENERATION_CONCEPT_COOLDOWNS_OUTPUT = "generation_output_id";
const GENERATION_REUSE_AUTHORIZATIONS = "generation_reuse_authorizations";
const EXPORTS = "exports";

/**
 * Every table/column pair the SQL below names, validated against the schema by
 * `scripts/check-db-test-entry-points.ts`.
 *
 * This list is the place a later table gets added the moment a suite writes to
 * it: a table swept by nothing accumulates `db_test` rows forever.
 */
export const DB_TEST_SWEEP_TARGETS: ReadonlyArray<DbTestSweepTarget> = [
  { table: ASSET_DERIVATIVES, column: ASSET_DERIVATIVES_ASSET },
  {
    table: ASSET_IMAGE_REPRESENTATION_JOBS,
    column: ASSET_IMAGE_REPRESENTATION_JOBS_ASSET,
  },
  {
    table: ASSET_IMAGE_REPRESENTATIONS,
    column: ASSET_IMAGE_REPRESENTATIONS_ASSET,
  },
  {
    table: ASSET_RETRIEVAL_PROJECTIONS,
    column: ASSET_RETRIEVAL_PROJECTIONS_REPRESENTATION,
  },
  {
    table: ASSET_RETRIEVAL_PROJECTION_OPERATIONS,
    column: ASSET_RETRIEVAL_PROJECTION_OPERATIONS_PROJECTION,
  },
  { table: ASSETS, column: ASSETS_CREATED_BY },
  { table: AUDIT_EVENTS, column: AUDIT_EVENTS_ACTION },
  { table: AUDIT_EVENTS, column: AUDIT_EVENTS_ACTOR },
  { table: BLOB_UPLOAD_INTENTS, column: BLOB_UPLOAD_INTENTS_ACTOR },
  { table: OUTBOX_EVENTS, column: OUTBOX_EVENTS_IDEMPOTENCY_KEY },
  { table: PRODUCTS, column: CREATED_BY },
  { table: AUDIENCES, column: CREATED_BY },
  { table: FUNNELS, column: CREATED_BY },
  { table: BRAND_RULES, column: CREATED_BY },
  { table: CLAIM_RULES, column: CREATED_BY },
  { table: PROMPT_TEMPLATES, column: CREATED_BY },
  { table: PROMPT_VERSIONS, column: CREATED_BY },
  { table: MODEL_ROUTES, column: CREATED_BY },
  { table: MODEL_ROUTE_VERSIONS, column: CREATED_BY },
  { table: GENERATION_POLICIES, column: CREATED_BY },
  { table: EXACT_COPY_COHORTS, column: CREATED_BY },
  { table: GENERATION_WORKFLOWS, column: CREATED_BY },
  { table: GENERATION_SOURCES, column: GENERATION_WORKFLOW },
  { table: GENERATION_ATTEMPTS, column: GENERATION_WORKFLOW },
  { table: GENERATION_FINGERPRINTS, column: GENERATION_WORKFLOW },
  { table: GENERATION_NOVELTY_RESERVATIONS, column: GENERATION_WORKFLOW },
  { table: GENERATION_NOVELTY_DECISIONS, column: GENERATION_WORKFLOW },
  { table: GENERATION_OUTPUTS, column: GENERATION_WORKFLOW },
  {
    table: GENERATION_OUTPUT_FILE_WRITE_INTENTS,
    column: GENERATION_WORKFLOW,
  },
  { table: GENERATION_OUTPUT_FILES, column: GENERATION_WORKFLOW },
  {
    table: GENERATION_EXACT_COPY_HASHES,
    column: GENERATION_EXACT_COPY_HASHES_OUTPUT,
  },
  { table: GENERATION_PROVIDER_OPERATIONS, column: GENERATION_WORKFLOW },
  { table: APPROVALS, column: GENERATION_WORKFLOW },
  {
    table: GENERATION_CONCEPT_COOLDOWNS,
    column: GENERATION_CONCEPT_COOLDOWNS_OUTPUT,
  },
  { table: GENERATION_REUSE_AUTHORIZATIONS, column: GENERATION_WORKFLOW },
  { table: EXPORTS, column: GENERATION_WORKFLOW },
  { table: USERS, column: USERS_ID },
  { table: USERS, column: USERS_CLERK_ID },
];

/** The tables the sweep clears, for the reserved-namespace coverage check. */
export const DB_TEST_SWEPT_TABLES: ReadonlySet<string> = new Set(
  DB_TEST_SWEEP_TARGETS.map((target) => target.table),
);

/**
 * Runs a set of DELETEs, in order, until a full pass removes nothing.
 * Self-referencing restricting foreign keys make a single multi-row DELETE
 * order-dependent, so lineage tables are cleared leaf-first, one generation
 * per pass — and because an iterating workflow points at a parent output
 * owned by another workflow, outputs, attempts, and workflows have to be
 * peeled together rather than one table at a time.
 */
async function deleteUntilStable(
  pool: Pool,
  statements: readonly string[],
): Promise<void> {
  for (;;) {
    let removed = 0;
    for (const statement of statements) {
      const result = await pool.query(statement);
      removed += result.rowCount ?? 0;
    }
    if (removed === 0) return;
  }
}

export async function sweepDbTestLeftovers(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(
      `DELETE FROM ${AUDIT_EVENTS} WHERE target_type = 'blob_upload' AND target_id IN (SELECT id::text FROM ${BLOB_UPLOAD_INTENTS} WHERE ${BLOB_UPLOAD_INTENTS_ACTOR} IN (SELECT ${USERS_ID} FROM ${USERS} WHERE ${USERS_CLERK_ID} LIKE '${DB_TEST_PREFIX_PATTERN}'))`,
    );
    // System-actor events on assets (quarantine, expiry rejection) carry no
    // reserved action and no actor, so they are reachable only through the
    // asset's creator — the same route the blob_upload delete above takes.
    await pool.query(
      `DELETE FROM ${AUDIT_EVENTS} WHERE target_type = 'asset' AND target_id IN (SELECT id::text FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (SELECT ${USERS_ID} FROM ${USERS} WHERE ${USERS_CLERK_ID} LIKE '${DB_TEST_PREFIX_PATTERN}'))`,
    );
    await pool.query(
      `DELETE FROM ${AUDIT_EVENTS} WHERE ${AUDIT_EVENTS_ACTION} LIKE '${DB_TEST_PREFIX_PATTERN}'`,
    );
    // Also by actor: a suite that records a *product* action against a reserved
    // person would otherwise leave a row the prefix cannot see, and that row
    // then blocks the `users` delete below on the restricting foreign key.
    await pool.query(
      `DELETE FROM ${AUDIT_EVENTS} WHERE ${AUDIT_EVENTS_ACTOR} IN (SELECT ${USERS_ID} FROM ${USERS} WHERE ${USERS_CLERK_ID} LIKE '${DB_TEST_PREFIX_PATTERN}')`,
    );
    await pool.query(
      `DELETE FROM ${OUTBOX_EVENTS} WHERE ${OUTBOX_EVENTS_IDEMPOTENCY_KEY} LIKE '${DB_TEST_PREFIX_PATTERN}'`,
    );
    const reservedUsers = `SELECT ${USERS_ID} FROM ${USERS} WHERE ${USERS_CLERK_ID} LIKE '${DB_TEST_PREFIX_PATTERN}'`;
    const reservedWorkflows = `SELECT id FROM ${GENERATION_WORKFLOWS} WHERE ${CREATED_BY} IN (${reservedUsers})`;
    const reservedOutputs = `SELECT id FROM ${GENERATION_OUTPUTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`;
    // A real generation request owns an ordinary UUID outbox identity, so its
    // idempotency key cannot use the db_test text prefix. Reach that launch row
    // through the reserved creator before removing the workflow that names it.
    await pool.query(
      `DELETE FROM ${OUTBOX_EVENTS} WHERE id IN (SELECT ${GENERATION_WORKFLOW_LAUNCH_EVENT} FROM ${GENERATION_WORKFLOWS} WHERE ${CREATED_BY} IN (${reservedUsers}))`,
    );
    // Sources point at assets and nothing points at sources, so they go
    // before the asset chain; the asset chain goes before the rest of the
    // generation domain because a promoted asset points at the output and
    // file it came from (Phase 4).
    await pool.query(
      `DELETE FROM ${GENERATION_SOURCES} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    // Projection operations restrict projections, projections restrict their
    // immutable representation, and representation jobs may also restrict an
    // artifact. Clear those dependencies before the asset children.
    await pool.query(
      `DELETE FROM ${ASSET_RETRIEVAL_PROJECTION_OPERATIONS} WHERE ${ASSET_RETRIEVAL_PROJECTION_OPERATIONS_PROJECTION} IN (SELECT p.id FROM ${ASSET_RETRIEVAL_PROJECTIONS} p INNER JOIN ${ASSET_IMAGE_REPRESENTATIONS} r ON r.id = p.${ASSET_RETRIEVAL_PROJECTIONS_REPRESENTATION} WHERE r.${ASSET_IMAGE_REPRESENTATIONS_ASSET} IN (SELECT ${ASSETS_ID} FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers})))`,
    );
    await pool.query(
      `DELETE FROM ${ASSET_RETRIEVAL_PROJECTIONS} WHERE ${ASSET_RETRIEVAL_PROJECTIONS_REPRESENTATION} IN (SELECT id FROM ${ASSET_IMAGE_REPRESENTATIONS} WHERE ${ASSET_IMAGE_REPRESENTATIONS_ASSET} IN (SELECT ${ASSETS_ID} FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers})))`,
    );
    await pool.query(
      `DELETE FROM ${ASSET_IMAGE_REPRESENTATION_JOBS} WHERE ${ASSET_IMAGE_REPRESENTATION_JOBS_ASSET} IN (SELECT ${ASSETS_ID} FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers}))`,
    );
    await pool.query(
      `DELETE FROM ${ASSET_IMAGE_REPRESENTATIONS} WHERE ${ASSET_IMAGE_REPRESENTATIONS_ASSET} IN (SELECT ${ASSETS_ID} FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers}))`,
    );
    await pool.query(
      `DELETE FROM ${ASSET_DERIVATIVES} WHERE ${ASSET_DERIVATIVES_ASSET} IN (SELECT ${ASSETS_ID} FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers}))`,
    );
    await pool.query(
      `DELETE FROM ${BLOB_UPLOAD_INTENTS} WHERE ${BLOB_UPLOAD_INTENTS_ACTOR} IN (${reservedUsers})`,
    );
    await pool.query(
      `DELETE FROM ${ASSETS} WHERE ${ASSETS_CREATED_BY} IN (${reservedUsers})`,
    );
    // The rest of the generation domain, children before parents. Everything
    // is reachable through its workflow's creator or its own creator.
    await pool.query(
      `DELETE FROM ${GENERATION_PROVIDER_OPERATIONS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_EXACT_COPY_HASHES} WHERE ${GENERATION_EXACT_COPY_HASHES_OUTPUT} IN (${reservedOutputs})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_OUTPUT_FILE_WRITE_INTENTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    // Phase 4 governance rows: exports and reuse authorizations point at
    // outputs and workflows; cooldowns point at approvals, outputs, and
    // fingerprints; approvals point at outputs and workflows.
    await pool.query(
      `DELETE FROM ${EXPORTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_CONCEPT_COOLDOWNS} WHERE ${GENERATION_CONCEPT_COOLDOWNS_OUTPUT} IN (${reservedOutputs})`,
    );
    await pool.query(
      `DELETE FROM ${APPROVALS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_REUSE_AUTHORIZATIONS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_OUTPUT_FILES} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_NOVELTY_DECISIONS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_NOVELTY_RESERVATIONS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    await pool.query(
      `DELETE FROM ${GENERATION_FINGERPRINTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows})`,
    );
    // Outputs and attempts reference themselves with restricting keys, and a
    // single DELETE's constraint checks are row-order-dependent under
    // RESTRICT — so leaves are peeled until the lineage is gone. An
    // iterating workflow also points at its parent output (Phase 4), so an
    // output is a leaf only once no output and no workflow names it as a
    // parent, and its workflow can go only once its outputs and attempts
    // have; the three are peeled together until a pass removes nothing.
    await deleteUntilStable(pool, [
      `DELETE FROM ${GENERATION_OUTPUTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows}) AND id NOT IN (SELECT ${GENERATION_OUTPUTS_PARENT} FROM ${GENERATION_OUTPUTS} WHERE ${GENERATION_OUTPUTS_PARENT} IS NOT NULL) AND id NOT IN (SELECT ${GENERATION_OUTPUTS_PARENT} FROM ${GENERATION_WORKFLOWS} WHERE ${GENERATION_OUTPUTS_PARENT} IS NOT NULL)`,
      `DELETE FROM ${GENERATION_ATTEMPTS} WHERE ${GENERATION_WORKFLOW} IN (${reservedWorkflows}) AND id NOT IN (SELECT ${GENERATION_ATTEMPTS_PARENT} FROM ${GENERATION_ATTEMPTS} WHERE ${GENERATION_ATTEMPTS_PARENT} IS NOT NULL) AND id NOT IN (SELECT generation_attempt_id FROM ${GENERATION_OUTPUTS})`,
      `DELETE FROM ${GENERATION_WORKFLOWS} WHERE ${CREATED_BY} IN (${reservedUsers}) AND id NOT IN (SELECT ${GENERATION_WORKFLOW} FROM ${GENERATION_OUTPUTS}) AND id NOT IN (SELECT ${GENERATION_WORKFLOW} FROM ${GENERATION_ATTEMPTS})`,
    ]);
    // Governed configuration: rule and version rows before the records they
    // reference, then the records. Versions are normally reachable through
    // their creator. Parent reachability also recovers a namespace poisoned by
    // an older overlapping run that paired one process's reserved parent with
    // another process's version before either could finish cleanup.
    await pool.query(
      `DELETE FROM ${CLAIM_RULES} WHERE ${CREATED_BY} IN (${reservedUsers})`,
    );
    await pool.query(
      `DELETE FROM ${PROMPT_VERSIONS} WHERE ${CREATED_BY} IN (${reservedUsers}) OR ${PROMPT_VERSIONS_TEMPLATE} IN (SELECT ${PROMPT_TEMPLATES_ID} FROM ${PROMPT_TEMPLATES} WHERE ${CREATED_BY} IN (${reservedUsers}))`,
    );
    await pool.query(
      `DELETE FROM ${MODEL_ROUTE_VERSIONS} WHERE ${CREATED_BY} IN (${reservedUsers}) OR ${MODEL_ROUTE_VERSIONS_ROUTE} IN (SELECT ${MODEL_ROUTES_ID} FROM ${MODEL_ROUTES} WHERE ${CREATED_BY} IN (${reservedUsers}))`,
    );
    for (const table of [
      PRODUCTS,
      AUDIENCES,
      FUNNELS,
      BRAND_RULES,
      PROMPT_TEMPLATES,
      MODEL_ROUTES,
      GENERATION_POLICIES,
      EXACT_COPY_COHORTS,
    ]) {
      await pool.query(
        `DELETE FROM ${table} WHERE ${CREATED_BY} IN (${reservedUsers})`,
      );
    }
    await pool.query(
      `DELETE FROM ${USERS} WHERE ${USERS_CLERK_ID} LIKE '${DB_TEST_PREFIX_PATTERN}'`,
    );
  } finally {
    await pool.end();
  }
}
