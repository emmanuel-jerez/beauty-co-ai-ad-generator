import type { DatabaseWriter } from "~/lib/db/client.server";
import type { AuditEvent } from "~/lib/db/db.types";
import { auditEvents } from "~/lib/db/schema";
import type { AuditEventInput } from "~/schemas/audit";

import { auditEventValues } from "./audit-event";

/**
 * Writing the history: who did what, to which thing, when (product brief §20).
 *
 * One function, because an append-only table has exactly one operation. There
 * is no update, no delete, and no read helper yet — the first screen that
 * displays history will need a query shaped by what it actually shows, and
 * guessing at it now would produce a DAO nobody calls.
 *
 * **Pass the transaction when there is one.** `DatabaseWriter` accepts either
 * the pool or a transaction handle, so that an action with no business write of
 * its own — a sign-in, an export download — is not forced to open an empty
 * transaction. When there *is* a business write, pass its transaction: an audit
 * row that commits while the thing it describes rolls back is a history of
 * something that never happened.
 */
export async function recordAuditEvent(
  writer: DatabaseWriter,
  input: AuditEventInput,
): Promise<AuditEvent> {
  const rows = await writer
    .insert(auditEvents)
    .values(auditEventValues(input))
    .returning();

  const row = rows[0];
  if (row === undefined) {
    // A `RETURNING` clause on a single-row insert always yields that row, so an
    // empty result means the driver returned something this code does not
    // understand. Failing here keeps it from becoming a confusing undefined
    // further along — and, because this runs inside the caller's transaction,
    // takes the unaudited business write down with it.
    throw new Error(
      "Recording an audit event wrote no row; the insert returned nothing.",
    );
  }

  return row;
}
