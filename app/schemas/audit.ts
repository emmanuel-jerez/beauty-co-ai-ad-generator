import { z } from "zod";

// `app/schemas/` is the shared home for Zod schemas (invariant 14 in
// docs/AGENTS.md). These describe an audit record: what this workspace is
// willing to write into `audit_events`, which is append-only and therefore the
// one table where a bad value can never be corrected in place.
//
// Every schema below is paired with a CHECK constraint in
// `app/lib/db/schema.ts`, and `app/lib/audit/audit.db.test.ts` drives the
// pairing against a real Postgres. The Zod half exists so a malformed record
// fails at the edge of the request naming the field, rather than deep in a
// transaction naming a constraint.

/**
 * Who acted. Two kinds, and the distinction is load-bearing rather than
 * cosmetic: a `user` event names a row in `users`, and a `system` event — a
 * cron sweep, a workflow continuation, a webhook — names nobody, because
 * inventing a service account to satisfy a NOT NULL would put a fictional
 * person in the history.
 */
export const auditActorKindSchema = z.enum(["user", "system"]);

export type AuditActorKind = z.infer<typeof auditActorKindSchema>;

/** Every actor kind, for iteration (constraint parity tests, filters). */
export const AUDIT_ACTOR_KINDS: readonly AuditActorKind[] =
  auditActorKindSchema.options;

/**
 * What happened, as a dotted namespace: `library.asset.promoted`,
 * `generation.run.started`.
 *
 * Deliberately a *format* rather than an enumeration. The action vocabulary
 * grows with every phase of the product, and pinning it to a CHECK listing the
 * allowed values would make each new audited action a database migration —
 * which is the kind of friction that ends with actions going unrecorded. The
 * format still rules out the failures that matter: a blank string, a sentence
 * someone typed, and the mixed spellings (`Library.Asset.Promoted`) that make a
 * history unsearchable.
 *
 * At least two segments, so the first is always a namespace. `db_test.*` is a
 * legal action for that reason: it is what the database suite writes, and
 * `scripts/db-test-sweep.ts` clears the namespace by that prefix.
 */
const AUDIT_ACTION_SHAPE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/u;

export const auditActionSchema = z.string().trim().regex(AUDIT_ACTION_SHAPE, {
  error:
    "must be a dotted lowercase action namespace, for example library.asset.promoted",
});

/**
 * What it happened to, as a single lowercase token naming the kind of thing
 * (`asset`, `generation_run`, `user`). The identifier beside it is opaque —
 * a UUID today, possibly a Clerk or blob identifier later — so only emptiness is
 * ours to judge.
 */
const AUDIT_TARGET_TYPE_SHAPE = /^[a-z0-9_]+$/u;

export const auditTargetTypeSchema = z
  .string()
  .trim()
  .regex(AUDIT_TARGET_TYPE_SHAPE, {
    error: "must be a lowercase target type, for example generation_run",
  });

export const auditTargetIdSchema = z
  .string()
  .trim()
  .min(1, { error: "must be a non-empty identifier" });

/**
 * Keys an audit record may not carry, matched case-insensitively as substrings.
 *
 * "Safe metadata" (product brief §20) is the requirement; this list is what
 * makes it enforceable. An audit trail is read by more people than the code
 * that writes it, is retained far longer than a log line, and can never be
 * edited — so a secret that lands in one is a secret that stays. The brief's
 * requirement to keep secrets, prompts, private file URLs, and sensitive
 * content out of logs and external integrations applies here too.
 *
 * This is a floor, not a proof: a caller determined to smuggle a credential
 * through a key named `note` will succeed. What it stops is the accident —
 * spreading a request context or a config object into the metadata — which is
 * how this actually happens.
 */
const FORBIDDEN_METADATA_KEY_FRAGMENTS: readonly string[] = [
  "authorization",
  "connectionstring",
  "cookie",
  "credential",
  "database_url",
  "databaseurl",
  "dsn",
  "password",
  "secret",
  "session",
  "token",
  "apikey",
  "api_key",
  "private_key",
  "privatekey",
];

/**
 * How large one record's metadata may be, serialized. An audit row is a fact
 * about what happened, not a copy of the thing it happened to: a generated
 * advertorial, a prompt, or an uploaded file's contents in here would make the
 * table both a retention liability and unusable to read.
 */
export const AUDIT_METADATA_MAX_BYTES = 4_096;

function forbiddenMetadataKey(key: string): string | undefined {
  const normalized: string = key.toLowerCase();
  return FORBIDDEN_METADATA_KEY_FRAGMENTS.find((fragment: string) =>
    normalized.includes(fragment),
  );
}

/**
 * The safe metadata an audit record may carry: a flat-ish JSON object, small,
 * with no key that reads like a credential.
 *
 * Nesting is allowed — a `{ from, to }` pair describing a state change is the
 * common case — and the key check recurses into it, because a credential nested
 * two levels down is exactly as retained as one at the top.
 */
export const auditMetadataSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value: Record<string, unknown>, ctx: z.RefinementCtx) => {
    for (const [key, path] of walkKeys(value)) {
      const fragment: string | undefined = forbiddenMetadataKey(key);
      if (fragment !== undefined) {
        ctx.addIssue({
          code: "custom",
          path,
          message: `must not carry "${fragment}" in a key: audit metadata is append-only and long-lived, so it holds no credentials or session material`,
        });
      }
    }

    const serialized: string = safeStringify(value);
    // `TextEncoder`, not `Buffer`: this directory is the shared home for schemas
    // (invariant 14 in docs/AGENTS.md), so anything here has to run in a browser
    // as well as on the server, and `Buffer` is a Node global that neither test
    // environment would have caught the absence of.
    const bytes: number = new TextEncoder().encode(serialized).length;
    if (bytes > AUDIT_METADATA_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        message: `must serialize to at most ${AUDIT_METADATA_MAX_BYTES} bytes, but was ${bytes}: an audit record describes what happened rather than copying it`,
      });
    }
  });

export type AuditMetadata = z.infer<typeof auditMetadataSchema>;

/**
 * Every key in the object, with the path that reaches it, arrays included.
 * Written iteratively rather than recursively so a deeply nested or
 * self-referential value cannot blow the stack on a request path.
 */
function* walkKeys(
  root: Record<string, unknown>,
): Generator<[string, Array<string | number>]> {
  const seen = new WeakSet<object>();
  const stack: Array<{ value: unknown; path: Array<string | number> }> = [
    { value: root, path: [] },
  ];

  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) continue;
    const { value, path } = next;
    if (typeof value !== "object" || value === null) continue;
    if (seen.has(value)) continue;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        stack.push({ value: item, path: [...path, index] });
      }
      continue;
    }

    for (const [key, item] of Object.entries(value)) {
      yield [key, [...path, key]];
      stack.push({ value: item, path: [...path, key] });
    }
  }
}

/**
 * `JSON.stringify` throws on a circular structure and returns `undefined` for a
 * bare `undefined`. Either would surface as an unrelated error from a size
 * check, so both become a value the size check can judge.
 */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    // A circular object is over any size limit in the only sense that matters:
    // it cannot be stored as JSONB at all.
    return "x".repeat(AUDIT_METADATA_MAX_BYTES + 1);
  }
}

/**
 * One complete audit record, as callers supply it.
 *
 * The actor is a discriminated union rather than a nullable user ID, so "a
 * system event" and "a user event whose user was forgotten" cannot be spelled
 * the same way. `audit_events_actor_check` enforces the same pairing in
 * Postgres.
 */
export const auditActorSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("user"),
    userId: z.uuid({ error: "must be the users.id UUID of the actor" }),
  }),
  z.object({ kind: z.literal("system") }),
]);

export type AuditActor = z.infer<typeof auditActorSchema>;

export const auditEventInputSchema = z.object({
  actor: auditActorSchema,
  action: auditActionSchema,
  targetType: auditTargetTypeSchema,
  /** Absent when the action targets a kind of thing rather than one row. */
  targetId: auditTargetIdSchema
    .nullish()
    .transform((value: string | null | undefined) => value ?? null),
  metadata: auditMetadataSchema.default({}),
});

export type AuditEventInput = z.input<typeof auditEventInputSchema>;
export type ParsedAuditEvent = z.infer<typeof auditEventInputSchema>;
