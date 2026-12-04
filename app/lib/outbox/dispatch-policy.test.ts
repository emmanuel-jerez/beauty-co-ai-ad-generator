import { describe, expect, it } from "vitest";

import {
  DEFAULT_MAX_OUTBOX_ATTEMPTS,
  OUTBOX_CLAIM_TIMEOUT_MS,
  OUTBOX_RETRY_BASE_DELAY_MS,
  OUTBOX_RETRY_MAX_DELAY_MS,
  outboxFailureOutcome,
  outboxRetryDelayMs,
  stalledClaimCutoff,
} from "./dispatch-policy";

const NOW = new Date("2026-08-18T12:00:00.000Z");

describe("outboxRetryDelayMs", () => {
  it("waits the base delay after the first failure", () => {
    expect(outboxRetryDelayMs(1)).toBe(OUTBOX_RETRY_BASE_DELAY_MS);
  });

  it("doubles with each further attempt", () => {
    expect(outboxRetryDelayMs(2)).toBe(OUTBOX_RETRY_BASE_DELAY_MS * 2);
    expect(outboxRetryDelayMs(3)).toBe(OUTBOX_RETRY_BASE_DELAY_MS * 4);
  });

  it("stops doubling at the ceiling so a backlog still drains", () => {
    expect(outboxRetryDelayMs(20)).toBe(OUTBOX_RETRY_MAX_DELAY_MS);
  });

  it("treats a zero or negative attempt count as the first failure", () => {
    expect(outboxRetryDelayMs(0)).toBe(OUTBOX_RETRY_BASE_DELAY_MS);
    expect(outboxRetryDelayMs(-3)).toBe(OUTBOX_RETRY_BASE_DELAY_MS);
  });
});

describe("outboxFailureOutcome", () => {
  it("schedules a retry while the budget lasts", () => {
    const outcome = outboxFailureOutcome({ attempts: 1, now: NOW });

    expect(outcome).toEqual({
      kind: "retry",
      availableAt: new Date(NOW.getTime() + OUTBOX_RETRY_BASE_DELAY_MS),
    });
  });

  it("gives up once the budget is spent", () => {
    // Terminal on purpose: an event retried forever is an event nobody is ever
    // told about.
    const outcome = outboxFailureOutcome({
      attempts: DEFAULT_MAX_OUTBOX_ATTEMPTS,
      now: NOW,
    });

    expect(outcome.kind).toBe("exhausted");
  });

  it("honours a caller-supplied budget", () => {
    expect(
      outboxFailureOutcome({ attempts: 2, maxAttempts: 2, now: NOW }).kind,
    ).toBe("exhausted");
  });
});

describe("stalledClaimCutoff", () => {
  it("looks back one claim timeout", () => {
    expect(stalledClaimCutoff(NOW)).toEqual(
      new Date(NOW.getTime() - OUTBOX_CLAIM_TIMEOUT_MS),
    );
  });

  it("is far longer than one sweep could take", () => {
    // A slow dispatcher must never have its rows stolen by the next sweep:
    // that is how one event gets delivered twice.
    expect(OUTBOX_CLAIM_TIMEOUT_MS).toBeGreaterThan(60_000);
  });
});
