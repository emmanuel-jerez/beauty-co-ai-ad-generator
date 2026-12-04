/**
 * The narrow slice of Neon's HTTP API two pipeline jobs share, plus the
 * parsing and redaction that make its answers safe to act on.
 *
 * Extracted when `deploy-preview` became the second caller: the rehearsal
 * creates a branch and this module's other consumer selects one, but both talk
 * to the same API with the same project-scoped key, and both have to treat
 * every field of a response as untrusted until it has been read deliberately.
 * A second hand-rolled reader of `parent_id` or `default` is exactly how a
 * guard that refuses the production branch stops refusing it.
 *
 * Nothing here logs. The API key and any connection URI a response carries are
 * the caller's to hold and redact, and `redactSecrets` is what they redact
 * with.
 */

const NEON_API_BASE_URL = "https://console.neon.tech/api/v2";

/** The credentials and coordinates every request below needs. */
export interface NeonProjectAccess {
  /** `NEON_API_KEY` — the project-scoped key; never logged. */
  readonly neonApiKey: string;
  /** `NEON_PROJECT_ID` — the Neon project to address. */
  readonly neonProjectId: string;
}

export type NeonRequestMethod = "GET" | "POST" | "DELETE";

/** One request against this project, with the key in the header and nowhere else. */
export async function neonRequest(
  access: NeonProjectAccess,
  fetchImpl: typeof fetch,
  method: NeonRequestMethod,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetchImpl(
    `${NEON_API_BASE_URL}/projects/${encodeURIComponent(access.neonProjectId)}${path}`,
    {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${access.neonApiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
}

/**
 * Replaces every occurrence of each secret so no caller can echo one.
 *
 * Blunt on purpose: `pg` error messages can embed the address they failed
 * against, and a URL-encoded password inside one is still a password. Replacing
 * the literal value everywhere it appears beats trying to recognize the shapes
 * a credential might have been formatted into.
 */
export function redactSecrets(
  message: string,
  secrets: readonly (string | undefined)[],
): string {
  let redacted = message;
  for (const secret of secrets) {
    if (secret !== undefined && secret !== "") {
      redacted = redacted.split(secret).join("[redacted]");
    }
  }
  return redacted;
}

/** The fields of a Neon branch this repository makes decisions on. */
export interface NeonBranchSummary {
  readonly id: string;
  readonly parentId: string | undefined;
  readonly isDefault: boolean;
  /**
   * Neon's own branch protection. The production branch is marked protected in
   * the console (README § Delivery), which makes this a statement about a
   * branch that does not come from the pinned ids — useful precisely when one
   * of those is wrong, and worth nothing when Neon omits the field, since an
   * absent flag reads as `false`. A belt, not the trousers.
   */
  readonly isProtected: boolean;
  readonly currentState: string | undefined;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function property(value: unknown, key: string): unknown {
  return isObject(value) && Object.prototype.hasOwnProperty.call(value, key)
    ? value[key]
    : undefined;
}

/**
 * Reads a branch object, or `undefined` when the response does not describe
 * one. Absent booleans read as `false` and absent strings as `undefined`.
 *
 * Which way each of those fails is worth being exact about, because it differs.
 * A caller asking "must have a parent" fails closed: a `parent_id` Neon stops
 * sending reads as absent and the branch is refused. A caller asking "must not
 * be the default" fails **open**: a `default` or `protected` flag Neon stops
 * sending reads as `false` and the branch passes. That is acceptable only
 * because no decision in this repository rests on those two flags alone —
 * every consumer also pins the ids it will accept, and a deployment that gets
 * past all of it still meets the runtime guard in
 * `app/lib/db/deployment-database.server.ts`, which compares hosts rather than
 * flags. Do not add a consumer whose only refusal is one of these booleans.
 */
export function parseNeonBranch(value: unknown): NeonBranchSummary | undefined {
  const id = property(value, "id");
  if (typeof id !== "string" || id === "") return undefined;

  const parentId = property(value, "parent_id");
  const currentState = property(value, "current_state");
  return {
    id,
    parentId: typeof parentId === "string" ? parentId : undefined,
    isDefault: property(value, "default") === true,
    isProtected: property(value, "protected") === true,
    currentState: typeof currentState === "string" ? currentState : undefined,
  };
}
