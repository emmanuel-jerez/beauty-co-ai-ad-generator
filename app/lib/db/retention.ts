/**
 * How long each table keeps its rows.
 *
 * One module rather than a constant beside each table, because "how long do we
 * keep things" is a question people ask about the system, not about a file —
 * and because the product brief marks retention windows as configuration that
 * must not be made irreversible in code (§27.2). Anything here is a documented
 * default with a stated reason, changeable without a migration.
 *
 * Nothing in Phase 1 deletes anything. The cleanup job that consumes these
 * belongs to the retention phase (brief §16); until it exists these constants
 * are the contract that job will be written against, and the numbers below are
 * the ones to argue about *now*, while both tables are empty.
 *
 * What is deliberately *not* here: the windows for generated material —
 * temporary outputs, semantic fingerprints, exact-copy hashes, concept
 * cooldowns, and export packages. Those are product policy the brief leaves
 * to an operator (§27.2, §27.12), so they live in the versioned generation
 * policy document (`app/schemas/generation-config.ts`) and are recorded on
 * each row as its own `expires_at`, `protected_until`, or `cooldown_until`.
 * This module holds only the system-history windows nobody selects through
 * the evaluation gate.
 */

/**
 * Audit history. Two years covers a full annual planning cycle plus the year
 * before it, which is the horizon "why was this claim approved?" is actually
 * asked over. Longer than the assets it describes, deliberately: the brief
 * requires that deletion and reconciliation preserve the minimum audit record
 * needed to explain what happened (§16), so the history outlives its subject.
 */
export const AUDIT_EVENT_RETENTION_DAYS = 730;

/**
 * Outbox rows that reached `dispatched`. The row's job ended when the consumer
 * accepted it; what is left is a short forensic window for "did that provider
 * call really run on Tuesday", answered against the outbox rather than against
 * a provider's dashboard.
 */
export const DISPATCHED_OUTBOX_EVENT_RETENTION_DAYS = 30;

/**
 * Outbox rows that reached `failed`. Kept far longer than dispatched ones for
 * the opposite reason: a failed row is the only record that something was owed
 * and never delivered, and deleting it on the dispatched schedule would quietly
 * erase the backlog nobody has triaged yet.
 */
export const FAILED_OUTBOX_EVENT_RETENTION_DAYS = 365;
