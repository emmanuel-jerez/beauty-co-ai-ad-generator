/**
 * Which database a pipeline-built preview deployment runs on, decided by the
 * pipeline instead of by a dashboard.
 *
 * The arrangement this replaces was made by hand on 2026-08-25, in a hurry, for
 * a good reason: until that day one Vercel variable row carried `DATABASE_URL`
 * for Production and Preview together, so every preview deployment — including
 * the delivery pipeline's own smoke sign-in, on every merge — read and wrote
 * production. Narrowing the managed row to Production and adding a
 * Preview-scoped row pointing at a dedicated Neon branch stopped that
 * immediately.
 *
 * What it did not do is give the repository any knowledge of it. Nothing here
 * named that branch, nothing re-created the row, and deleting it would have
 * quietly returned preview to having no database at all. This module is the
 * answer to that: `deploy-preview` asks Neon which branch preview belongs on,
 * proves it is not production's, and hands the connection string to that one
 * deployment. The dashboard row stays as the fallback for a deployment nobody's
 * pipeline made, but it is no longer the only thing standing between a preview
 * and production.
 *
 * Safety posture, in order of enforcement:
 *
 * - Fail closed outside a push pipeline on protected `main`, through the same
 *   gate `migration-rehearsal` passes (`scripts/main-pipeline-gate.ts`). A
 *   merge-request pipeline runs for unprotected refs, where the Neon key is
 *   withheld, and this module must never be the reason one is needed.
 * - The preview branch is pinned by the operator (`NEON_PREVIEW_BRANCH_ID`) and
 *   refused outright when it is the pinned production branch id.
 * - The branch Neon actually describes must independently look nothing like
 *   production before its connection string is fetched: not that same id, not
 *   the project's default branch, not a Neon-protected branch, and not a root
 *   branch. Four statements, so being wrong about one of them is survivable —
 *   but they are not equally strong, and pretending otherwise would be the
 *   whole point missed. The id and parent checks fail closed. The default and
 *   protected checks read absent flags as `false` (see `parseNeonBranch`), so a
 *   response that simply omits either one retires that belt silently. They are
 *   the belt, never the trousers.
 * - The API key and the resolved connection URI are never logged. What is
 *   logged is the branch id and the hostname, which are what an operator needs
 *   to confirm the job resolved what they think it did — and are not
 *   credentials, for the same reason `PRODUCTION_DATABASE_HOST` is a readable
 *   variable rather than a secret one.
 *
 * Deliberately not here: creating or deleting anything, and not the migration
 * either — this module only ever reads. The preview branch is long-lived and
 * operator-owned by the owner's decision of 2026-08-25: one branch every
 * preview shares, so a preview URL opened by hand still works days later,
 * rather than one branch per pipeline that dies with its job. A pipeline that
 * could create branches would therefore be a pipeline that could leak them,
 * bought for a lifecycle nobody asked for. Keeping that branch's schema level
 * with the committed migrations is `scripts/preview-migration.ts`, which
 * migrates only what this module resolved and adds no refusal of its own.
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
  type NeonBranchSummary,
} from "./neon-api";

/** Names this module in every refusal the shared gate raises. */
const PREVIEW_ACTION = "preview database resolution";

export interface PreviewDatabaseContext extends MainPipelineSignals {
  /** `NEON_API_KEY` — the project-scoped key; never logged. */
  neonApiKey: string | undefined;
  /** `NEON_PROJECT_ID` — the Neon project both branches live in. */
  neonProjectId: string | undefined;
  /** `NEON_PRODUCTION_BRANCH_ID` — the branch this module must never return. */
  neonProductionBranchId: string | undefined;
  /** `NEON_PREVIEW_BRANCH_ID` — the branch preview deployments belong on. */
  neonPreviewBranchId: string | undefined;
}

export type AllowedPreviewDatabaseContext = PreviewDatabaseContext & {
  neonApiKey: string;
  neonProjectId: string;
  neonProductionBranchId: string;
  neonPreviewBranchId: string;
};

export interface PreviewDatabaseDependencies {
  fetchImpl: typeof fetch;
  log: (message: string) => void;
}

/** Reads this module's signals out of a process environment. */
export function buildPreviewDatabaseContext(
  env: Record<string, string | undefined>,
): PreviewDatabaseContext {
  return {
    ...buildMainPipelineSignals(env),
    neonApiKey: env["NEON_API_KEY"],
    neonProjectId: env["NEON_PROJECT_ID"],
    neonProductionBranchId: env["NEON_PRODUCTION_BRANCH_ID"],
    neonPreviewBranchId: env["NEON_PREVIEW_BRANCH_ID"],
  };
}

/**
 * Throws unless this is a `main` push pipeline with both Neon branch ids
 * pinned and distinct. The distinctness check is here rather than beside the
 * response checks on purpose: two variables holding the same id is an operator
 * mistake, and it should be refused before a single request goes out.
 */
export function assertPreviewDatabaseAllowed(
  context: PreviewDatabaseContext,
): asserts context is AllowedPreviewDatabaseContext {
  assertMainPipeline(context, {
    action: PREVIEW_ACTION,
    confinement:
      "Resolving it needs the project-scoped Neon key, which only protected main pipelines receive — never a developer or agent machine.",
    protectionRationale:
      "handing a real connection string to a deployment from it",
  });

  assertCiVariablesPresent(PREVIEW_ACTION, [
    ["NEON_API_KEY", context.neonApiKey],
    ["NEON_PROJECT_ID", context.neonProjectId],
    ["NEON_PRODUCTION_BRANCH_ID", context.neonProductionBranchId],
    ["NEON_PREVIEW_BRANCH_ID", context.neonPreviewBranchId],
  ]);

  if (context.neonPreviewBranchId === context.neonProductionBranchId) {
    throw new Error(
      `Refusing ${PREVIEW_ACTION}: NEON_PREVIEW_BRANCH_ID and NEON_PRODUCTION_BRANCH_ID are the same branch. A preview deployment must not be handed production's database — see README § Delivery.`,
    );
  }
}

/**
 * The connection string a preview deployment should run on: the pinned preview
 * branch's read-write endpoint, for the one database on that branch.
 *
 * Returns the URI rather than logging or writing it, so the only code holding a
 * credential is the caller that asked for one.
 */
export async function resolvePreviewDatabaseUrl(
  context: PreviewDatabaseContext,
  dependencies: PreviewDatabaseDependencies,
): Promise<string> {
  assertPreviewDatabaseAllowed(context);

  const branch = await readPreviewBranch(context, dependencies.fetchImpl);
  const database = await readSoleBranchDatabase(
    context,
    dependencies.fetchImpl,
  );
  const uri = await readConnectionUri(
    context,
    dependencies.fetchImpl,
    database,
  );

  // A hostname, not a credential — and the one fact that lets an operator
  // confirm from the job log that preview went where they meant it to.
  dependencies.log(
    `[preview-database] Preview deployments will use Neon branch ${branch.id} (database ${JSON.stringify(database.name)}, host ${hostnameOf(uri)}).`,
  );

  return uri;
}

/**
 * Reads the pinned branch and refuses anything that could be production.
 *
 * The order is deliberate: the two checks that fail closed on a field Neon
 * stops sending — the pinned production id, and the requirement that this be
 * somebody's child — bracket the two that fail open. See `parseNeonBranch` for
 * why the flag checks cannot be the ones relied on.
 */
async function readPreviewBranch(
  context: AllowedPreviewDatabaseContext,
  fetchImpl: typeof fetch,
): Promise<NeonBranchSummary> {
  const response = await neonRequest(
    context,
    fetchImpl,
    "GET",
    `/branches/${encodeURIComponent(context.neonPreviewBranchId)}`,
  );
  if (!response.ok) {
    throw new Error(
      `Neon branch read returned status ${response.status} for NEON_PREVIEW_BRANCH_ID. The response body is not echoed here; check the branch still exists in the Neon console.`,
    );
  }

  const branch = parseNeonBranch(property(await response.json(), "branch"));
  if (branch === undefined) {
    throw new Error(
      "Neon branch read returned no parseable branch object for NEON_PREVIEW_BRANCH_ID; refusing to continue.",
    );
  }

  if (branch.id === context.neonProductionBranchId) {
    throw new Error(
      "Neon returned the pinned production branch for NEON_PREVIEW_BRANCH_ID; refusing to hand its connection string to a preview deployment.",
    );
  }
  if (branch.isDefault) {
    throw new Error(
      `Neon branch ${branch.id} is this project's default branch, which is where production lives; refusing to hand it to a preview deployment.`,
    );
  }
  if (branch.isProtected) {
    throw new Error(
      `Neon branch ${branch.id} is marked protected in Neon, which this project does to the production branch; refusing to hand it to a preview deployment.`,
    );
  }
  if (branch.parentId === undefined) {
    throw new Error(
      `Neon branch ${branch.id} has no parent, so it is a root branch rather than a copy-on-write child; refusing to hand it to a preview deployment.`,
    );
  }

  return branch;
}

interface NeonBranchDatabase {
  readonly name: string;
  readonly ownerName: string;
}

/**
 * The one database on the preview branch, and its owning role — both required
 * by Neon's connection-uri endpoint.
 *
 * Ambiguity fails rather than picking. A branch that grew a second database is
 * a branch nobody here understands any more, and guessing which one a
 * deployment meant is exactly the class of quiet wrong answer this whole plan
 * exists to stop.
 */
async function readSoleBranchDatabase(
  context: AllowedPreviewDatabaseContext,
  fetchImpl: typeof fetch,
): Promise<NeonBranchDatabase> {
  const response = await neonRequest(
    context,
    fetchImpl,
    "GET",
    `/branches/${encodeURIComponent(context.neonPreviewBranchId)}/databases`,
  );
  if (!response.ok) {
    throw new Error(
      `Neon database list returned status ${response.status} for the preview branch. The response body is not echoed here; check the branch in the Neon console.`,
    );
  }

  const raw: unknown = property(await response.json(), "databases");
  const entries: unknown[] = Array.isArray(raw) ? raw : [];
  const databases: NeonBranchDatabase[] = entries
    .map((entry: unknown): NeonBranchDatabase | undefined => {
      const name = property(entry, "name");
      const ownerName = property(entry, "owner_name");
      return typeof name === "string" &&
        name !== "" &&
        typeof ownerName === "string" &&
        ownerName !== ""
        ? { name, ownerName }
        : undefined;
    })
    .filter((entry): entry is NeonBranchDatabase => entry !== undefined);

  // Both counts, so an entry Neon sent that this code could not read cannot be
  // dropped on the floor and leave a survivor looking unambiguous.
  const sole = databases[0];
  if (sole === undefined || databases.length !== 1 || entries.length !== 1) {
    throw new Error(
      `Expected exactly one readable database on the preview branch, found ${String(databases.length)} of ${String(entries.length)}; refusing to guess which one a preview deployment meant.`,
    );
  }
  return sole;
}

/** The read-write connection URI Neon builds for that branch and database. */
async function readConnectionUri(
  context: AllowedPreviewDatabaseContext,
  fetchImpl: typeof fetch,
  database: NeonBranchDatabase,
): Promise<string> {
  const query = new URLSearchParams({
    branch_id: context.neonPreviewBranchId,
    database_name: database.name,
    role_name: database.ownerName,
  });
  const response = await neonRequest(
    context,
    fetchImpl,
    "GET",
    `/connection_uri?${query.toString()}`,
  );
  if (!response.ok) {
    throw new Error(
      `Neon connection-uri read returned status ${response.status} for the preview branch. The response body is not echoed here.`,
    );
  }

  const uri: unknown = property(await response.json(), "uri");
  if (typeof uri !== "string" || uri === "") {
    throw new Error(
      "Neon connection-uri read returned no URI for the preview branch; refusing to deploy without a database.",
    );
  }
  return uri;
}

/** The hostname alone, or a placeholder if the URI is not one this can parse. */
function hostnameOf(uri: string): string {
  try {
    return new URL(uri).hostname;
  } catch (error: unknown) {
    // The URI is a credential, so nothing about a parse failure may quote it —
    // not the input, and not the parser's message, which echoes its input.
    void error;
    return "unparseable";
  }
}

/** Redacts this module's two secrets out of anything a caller is about to print. */
export function redactPreviewDatabaseSecrets(
  message: string,
  context: PreviewDatabaseContext,
  resolvedUrl: string | undefined,
): string {
  return redactSecrets(message, [context.neonApiKey, resolvedUrl]);
}
