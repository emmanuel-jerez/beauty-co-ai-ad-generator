import { describe, expect, it } from "vitest";

import {
  AUDIT_EVENT_RETENTION_DAYS,
  DISPATCHED_OUTBOX_EVENT_RETENTION_DAYS,
  FAILED_OUTBOX_EVENT_RETENTION_DAYS,
} from "./retention";

/**
 * Retention windows are configuration, not logic, so what is worth asserting is
 * the reasoning between them — the relationships a future edit could break
 * without anyone noticing that it had changed the policy rather than a number.
 */
describe("retention windows", () => {
  it("keeps audit history longer than any outbox row", () => {
    // The history has to outlive the events it describes: the brief requires
    // that deletion preserves the minimum record needed to explain what
    // happened.
    expect(AUDIT_EVENT_RETENTION_DAYS).toBeGreaterThan(
      FAILED_OUTBOX_EVENT_RETENTION_DAYS,
    );
  });

  it("keeps a failed outbox row far longer than a delivered one", () => {
    // A failed row is the only record that something was owed and never
    // delivered. Pruning it on the dispatched schedule would erase the backlog
    // nobody has triaged.
    expect(FAILED_OUTBOX_EVENT_RETENTION_DAYS).toBeGreaterThan(
      DISPATCHED_OUTBOX_EVENT_RETENTION_DAYS,
    );
  });

  it("states every window in whole days", () => {
    for (const days of [
      AUDIT_EVENT_RETENTION_DAYS,
      DISPATCHED_OUTBOX_EVENT_RETENTION_DAYS,
      FAILED_OUTBOX_EVENT_RETENTION_DAYS,
    ]) {
      expect(Number.isInteger(days)).toBe(true);
      expect(days).toBeGreaterThan(0);
    }
  });
});
