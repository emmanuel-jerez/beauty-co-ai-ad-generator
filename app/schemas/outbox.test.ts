import { describe, expect, it } from "vitest";

import {
  OUTBOX_EVENT_STATUSES,
  OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH,
  OUTBOX_PAYLOAD_MAX_BYTES,
  outboxEventInputSchema,
  outboxEventTypeSchema,
  outboxIdempotencyKeySchema,
  outboxPayloadSchema,
  TERMINAL_OUTBOX_EVENT_STATUSES,
} from "./outbox";

describe("outbox status vocabulary", () => {
  it("is the four states the dispatcher moves rows between", () => {
    expect([...OUTBOX_EVENT_STATUSES]).toEqual([
      "pending",
      "dispatching",
      "dispatched",
      "failed",
    ]);
  });

  it("marks exactly the two states nothing retries", () => {
    expect([...TERMINAL_OUTBOX_EVENT_STATUSES]).toEqual([
      "dispatched",
      "failed",
    ]);
  });
});

describe("outbox event type format", () => {
  it("accepts a dotted lowercase namespace", () => {
    expect(outboxEventTypeSchema.parse("generation.run.requested")).toBe(
      "generation.run.requested",
    );
  });

  it("rejects an unnamespaced type", () => {
    expect(outboxEventTypeSchema.safeParse("requested").success).toBe(false);
  });

  it("treats the separator as a literal dot", () => {
    expect(outboxEventTypeSchema.safeParse("generation@run").success).toBe(
      false,
    );
  });
});

describe("idempotency key shape", () => {
  it("rejects a blank key", () => {
    expect(outboxIdempotencyKeySchema.safeParse("  ").success).toBe(false);
  });

  it("rejects a key the unique index could not hold", () => {
    const oversized = "k".repeat(OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH + 1);

    expect(outboxIdempotencyKeySchema.safeParse(oversized).success).toBe(false);
  });
});

describe("outbox payload", () => {
  it("accepts an instruction that references what to act on", () => {
    expect(outboxPayloadSchema.parse({ generationRunId: "run-1" })).toEqual({
      generationRunId: "run-1",
    });
  });

  it("rejects a payload that copies the thing instead of naming it", () => {
    const result = outboxPayloadSchema.safeParse({
      document: "x".repeat(OUTBOX_PAYLOAD_MAX_BYTES + 1),
    });

    expect(result.success).toBe(false);
  });
});

describe("outbox event input", () => {
  it("defaults the payload to an empty object", () => {
    const parsed = outboxEventInputSchema.parse({
      idempotencyKey: "generation.run.requested:run-1",
      eventType: "generation.run.requested",
    });

    expect(parsed.payload).toEqual({});
    expect(parsed.availableAt).toBeUndefined();
  });

  it("carries a scheduled availability through untouched", () => {
    const availableAt = new Date("2026-09-01T00:00:00.000Z");
    const parsed = outboxEventInputSchema.parse({
      idempotencyKey: "reminder.sent:asset-1",
      eventType: "reminder.sent",
      availableAt,
    });

    expect(parsed.availableAt).toEqual(availableAt);
  });
});
