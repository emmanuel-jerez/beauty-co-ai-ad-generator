import type { NewAuditEvent } from "~/lib/db/db.types";
import { auditEventInputSchema, type AuditEventInput } from "~/schemas/audit";

/**
 * The pure half of audit recording: turn what a caller describes into the row
 * the database will accept, or fail with a message that names the field.
 *
 * Separated from the write so the rules are testable without a database, and so
 * the mapping that matters — a discriminated actor union collapsing into two
 * columns — has one place to live. `audit_events_actor_check` enforces the same
 * pairing in Postgres; this is the half that produces a readable error instead
 * of a constraint name.
 */

/**
 * Validate and flatten one audit record.
 *
 * Throws rather than returning a result union, and that is the deliberate
 * shape. A malformed audit record is a programmer error, not a business
 * outcome: there is no caller who can usefully handle "your action name had a
 * capital letter". Throwing inside the caller's transaction also rolls the
 * business write back with it, which is the behaviour the brief asks for —
 * every material action generates an audit record (§26), so an action that
 * cannot be audited must not commit.
 */
export function auditEventValues(input: AuditEventInput): NewAuditEvent {
  const parsed = auditEventInputSchema.safeParse(input);
  if (!parsed.success) {
    const issues: string = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `Invalid audit event — ${issues}. See app/schemas/audit.ts for what an audit record may contain.`,
    );
  }

  const { actor, action, targetType, targetId, metadata } = parsed.data;

  return {
    actorKind: actor.kind,
    actorUserId: actor.kind === "user" ? actor.userId : null,
    action,
    targetType,
    targetId,
    metadata,
  };
}
