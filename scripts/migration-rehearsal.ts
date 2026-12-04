/**
 * The production-data migration rehearsal behind the manual
 * `production-migration` button.
 *
 * `migration-validation` proves the committed migrations are SQL an empty
 * Postgres accepts; nothing before this module proved they apply to
 * *production data*. The `migration-rehearsal` job in `.gitlab-ci.yml` runs
 * this logic on every `main` pipeline: create a copy-on-write Neon branch of
 * the production branch, apply the committed migrations to it, and report the
 * result — so the button unblocks only behind a rehearsal that succeeded.
 *
 * Safety posture, in order of enforcement:
 *
 * - Fail closed outside a `main` push pipeline in GitLab CI, mirroring the
 *   gate in `app/lib/db/production-migrate.server.ts` (minus `CI_JOB_MANUAL`:
 *   the rehearsal is automatic by design — it informs the manual button, it
 *   is not one).
 * - The parent branch is pinned by the operator (`NEON_PRODUCTION_BRANCH_ID`),
 *   and the create response must describe a fresh child of exactly that
 *   parent — never the parent itself, never a default branch — before its id
 *   is recorded or its endpoint is touched.
 * - Deletion only ever targets the branch id this module's own create call
 *   returned (persisted through the injected state hooks), and refuses the
 *   configured production branch id even if that state were tampered with.
 * - Every created branch carries a short `expires_at`, so Neon deletes it
 *   even when the runner dies before `after_script` can.
 * - The API key and the returned connection URI are never logged; migration
 *   errors are redacted before they propagate, because `pg` error messages
 *   can embed connection details.
 */

import {
  assertCiVariablesPresent,
  assertMainPipeline,
  buildMainPipelineSignals,
  type MainPipelineSignals,
} from "./main-pipeline-gate";
import {
  neonRequest,
  parseNeonBranch,
  property,
  redactSecrets,
} from "./neon-api";

/** Names this module in every refusal the shared gate raises. */
const REHEARSAL_ACTION = "migration rehearsal";
/** Backstop TTL: `after_script` deletes promptly; Neon enforces this bound. */
const REHEARSAL_BRANCH_TTL_MS = 60 * 60 * 1000;
const BRANCH_READY_POLL_INTERVAL_MS = 2_000;
const BRANCH_READY_MAX_POLLS = 30;

export interface MigrationRehearsalContext extends MainPipelineSignals {
  /** `CI_JOB_ID` — unique per job attempt; names the rehearsal branch. */
  jobId: string | undefined;
  /** `NEON_API_KEY` — the project-scoped key; never logged. */
  neonApiKey: string | undefined;
  /** `NEON_PROJECT_ID` — the Neon project the production branch lives in. */
  neonProjectId: string | undefined;
  /** `NEON_PRODUCTION_BRANCH_ID` — the operator's statement of which branch holds production data. */
  neonProductionBranchId: string | undefined;
}

export type AllowedMigrationRehearsalContext = MigrationRehearsalContext & {
  jobId: string;
  neonApiKey: string;
  neonProjectId: string;
  neonProductionBranchId: string;
};

/** Reads the rehearsal's signals out of a process environment. */
export function buildMigrationRehearsalContext(
  env: Record<string, string | undefined>,
): MigrationRehearsalContext {
  return {
    ...buildMainPipelineSignals(env),
    jobId: env["CI_JOB_ID"],
    neonApiKey: env["NEON_API_KEY"],
    neonProjectId: env["NEON_PROJECT_ID"],
    neonProductionBranchId: env["NEON_PRODUCTION_BRANCH_ID"],
  };
}

/**
 * Throws unless every signal says this is a `main` push pipeline in GitLab CI
 * with the operator's Neon coordinates present. The checks run in blame
 * order, so the first message names the thing an operator can act on.
 */
export function assertMigrationRehearsalAllowed(
  context: MigrationRehearsalContext,
): asserts context is AllowedMigrationRehearsalContext {
  assertMainPipeline(context, {
    action: REHEARSAL_ACTION,
    confinement:
      "The rehearsal branches production data, so it runs only in the main-pipeline job — never on a developer or agent machine.",
    protectionRationale: "rehearsing against production data from it",
  });

  assertCiVariablesPresent(REHEARSAL_ACTION, [
    ["CI_JOB_ID", context.jobId],
    ["NEON_API_KEY", context.neonApiKey],
    ["NEON_PROJECT_ID", context.neonProjectId],
    ["NEON_PRODUCTION_BRANCH_ID", context.neonProductionBranchId],
  ]);
}

interface CreatedRehearsalBranch {
  branchId: string;
  connectionUri: string | undefined;
  currentState: string | undefined;
}

export interface MigrationRehearsalDependencies {
  fetchImpl: typeof fetch;
  /** Applies the committed migrations to the URI the create call returned. */
  migrate: (databaseUrl: string) => Promise<void>;
  log: (message: string) => void;
  /** Persists the created branch id so cleanup can target exactly it. */
  saveBranchId: (branchId: string) => void;
  now: () => Date;
  sleep: (milliseconds: number) => Promise<void>;
}

export interface MigrationRehearsalCleanupDependencies {
  fetchImpl: typeof fetch;
  log: (message: string) => void;
  /** The branch id a previous create call persisted, if any. */
  loadBranchId: () => string | undefined;
  /** Forgets the persisted id once the branch is confirmed gone. */
  clearBranchId: () => void;
}

/**
 * The rehearsal: gate, branch, migrate. The branch id is persisted before the
 * endpoint is touched, so a failed migration still leaves cleanup something
 * exact to delete.
 */
export async function runMigrationRehearsal(
  context: MigrationRehearsalContext,
  dependencies: MigrationRehearsalDependencies,
): Promise<void> {
  assertMigrationRehearsalAllowed(context);

  const branchName = `rehearsal-${context.jobId}`;
  const expiresAt = new Date(
    dependencies.now().getTime() + REHEARSAL_BRANCH_TTL_MS,
  ).toISOString();
  dependencies.log(
    `[migration-rehearsal] Gate passed: main push pipeline confirmed. Creating ephemeral branch "${branchName}" from ${context.neonProductionBranchId} (expires ${expiresAt}).`,
  );

  const created = await createRehearsalBranch(
    context,
    dependencies.fetchImpl,
    branchName,
    expiresAt,
  );
  dependencies.saveBranchId(created.branchId);
  dependencies.log(
    `[migration-rehearsal] Created branch ${created.branchId}; after_script deletes it, expires_at is the backstop.`,
  );

  // Validated child, recorded id — from here every failure path still leaves
  // after_script something exact to delete.
  if (created.connectionUri === undefined) {
    throw new Error(
      "Neon branch create returned no connection URI for the rehearsal endpoint; refusing to continue.",
    );
  }
  const connectionUri = created.connectionUri;

  await waitForBranchReady(context, dependencies, created);
  dependencies.log(
    "[migration-rehearsal] Branch ready. Applying the committed migrations to the production-data copy.",
  );

  try {
    await dependencies.migrate(connectionUri);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // `pg` errors can embed the address they failed against; the connection
    // URI carries a credential, so it must not survive into the job log. The
    // unredacted original rides along as `cause` for a debugger; the CLI
    // prints only this top-level message.
    throw new Error(
      `Rehearsal migration failed against the production-data copy — do not run production-migration until this is understood: ${redactSecrets(message, [connectionUri, context.neonApiKey])}`,
      { cause: error },
    );
  }

  dependencies.log(
    "[migration-rehearsal] Success: the committed migrations apply cleanly to a copy of production data.",
  );
}

/**
 * Deletes the branch a previous create call persisted — that id, exactly, and
 * nothing else. Runs from `after_script` regardless of the job's outcome; a
 * branch that is already gone (an earlier delete, or the TTL) is a success.
 */
export async function cleanupMigrationRehearsal(
  context: MigrationRehearsalContext,
  dependencies: MigrationRehearsalCleanupDependencies,
): Promise<void> {
  assertMigrationRehearsalAllowed(context);

  const branchId = dependencies.loadBranchId();
  if (branchId === undefined) {
    dependencies.log(
      "[migration-rehearsal] No rehearsal branch was recorded; nothing to delete.",
    );
    return;
  }

  // The persisted id is only ever one a validated create call returned, but a
  // deletion aimed at production data deserves its own last check.
  if (branchId === context.neonProductionBranchId) {
    throw new Error(
      "Refusing rehearsal cleanup: the recorded branch id equals NEON_PRODUCTION_BRANCH_ID. Cleanup only ever deletes the ephemeral child branch this job created.",
    );
  }

  const response = await neonRequest(
    context,
    dependencies.fetchImpl,
    "DELETE",
    `/branches/${encodeURIComponent(branchId)}`,
  );
  if (response.status === 404) {
    dependencies.clearBranchId();
    dependencies.log(
      `[migration-rehearsal] Branch ${branchId} is already absent (an earlier delete or the expires_at TTL).`,
    );
    return;
  }
  if (!response.ok) {
    throw new Error(
      `Rehearsal cleanup failed: Neon branch delete returned status ${response.status} for ${branchId}. The branch's expires_at TTL will remove it; check the Neon console.`,
    );
  }

  dependencies.clearBranchId();
  dependencies.log(
    `[migration-rehearsal] Deleted rehearsal branch ${branchId}.`,
  );
}

async function createRehearsalBranch(
  context: AllowedMigrationRehearsalContext,
  fetchImpl: typeof fetch,
  branchName: string,
  expiresAt: string,
): Promise<CreatedRehearsalBranch> {
  const response = await neonRequest(context, fetchImpl, "POST", "/branches", {
    branch: {
      parent_id: context.neonProductionBranchId,
      name: branchName,
      expires_at: expiresAt,
    },
    endpoints: [{ type: "read_write" }],
  });
  if (!response.ok) {
    throw new Error(
      `Neon branch create returned status ${response.status}. The response body is not echoed here; check the job's Neon project in the console.`,
    );
  }

  const body: unknown = await response.json();
  const branch = parseNeonBranch(property(body, "branch"));
  if (branch === undefined) {
    throw new Error(
      "Neon branch create returned no parseable branch object; refusing to continue.",
    );
  }

  // A create response describing anything but a fresh child of the pinned
  // production branch is refused before its id is recorded or its endpoint
  // touched. Nothing is deleted on this path — deletion only ever targets a
  // validated child id — so a strange-but-real branch is left to its TTL.
  if (branch.id === context.neonProductionBranchId) {
    throw new Error(
      "Neon branch create returned the production branch id itself rather than a fresh child; refusing to touch it.",
    );
  }
  if (branch.parentId !== context.neonProductionBranchId) {
    throw new Error(
      `Neon branch create returned a branch whose parent is ${JSON.stringify(branch.parentId)}, not the pinned NEON_PRODUCTION_BRANCH_ID; refusing to touch it. Its expires_at TTL will remove it.`,
    );
  }
  if (branch.isDefault) {
    throw new Error(
      "Neon branch create returned a default branch; a fresh rehearsal child is never the default. Refusing to touch it.",
    );
  }

  return {
    branchId: branch.id,
    connectionUri: firstConnectionUri(body),
    currentState: branch.currentState,
  };
}

/** Copy-on-write branches are fast but not instantaneous; wait, boundedly. */
async function waitForBranchReady(
  context: AllowedMigrationRehearsalContext,
  dependencies: MigrationRehearsalDependencies,
  created: CreatedRehearsalBranch,
): Promise<void> {
  if (created.currentState === "ready") return;

  for (let attempt = 1; attempt <= BRANCH_READY_MAX_POLLS; attempt += 1) {
    await dependencies.sleep(BRANCH_READY_POLL_INTERVAL_MS);
    const response = await neonRequest(
      context,
      dependencies.fetchImpl,
      "GET",
      `/branches/${encodeURIComponent(created.branchId)}`,
    );
    if (!response.ok) {
      throw new Error(
        `Neon branch read returned status ${response.status} while waiting for the rehearsal branch to become ready.`,
      );
    }
    const branch = parseNeonBranch(property(await response.json(), "branch"));
    if (branch?.currentState === "ready") return;
  }

  throw new Error(
    `Rehearsal branch ${created.branchId} did not become ready within ${String((BRANCH_READY_MAX_POLLS * BRANCH_READY_POLL_INTERVAL_MS) / 1000)}s; failing rather than migrating an unready branch. Its expires_at TTL will remove it.`,
  );
}

function firstConnectionUri(body: unknown): string | undefined {
  const uris = property(body, "connection_uris");
  if (!Array.isArray(uris)) return undefined;
  const first: unknown = uris[0];
  const uri = property(first, "connection_uri");
  return typeof uri === "string" && uri !== "" ? uri : undefined;
}
