import { describe, expect, it } from "vitest";

import {
  OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH,
  outboxEventTypeSchema,
  type OutboxEventType,
} from "~/schemas/outbox";

import { outboxIdempotencyKey } from "./idempotency";

function eventType(value: string): OutboxEventType {
  return outboxEventTypeSchema.parse(value);
}

describe("outboxIdempotencyKey", () => {
  it("produces the same key for the same inputs", () => {
    // The whole guarantee: a retried request has to collide with the row it
    // already wrote rather than enqueue a second effect.
    const build = (): string =>
      outboxIdempotencyKey({
        eventType: eventType("generation.run.requested"),
        parts: ["run-1", "v2"],
      });

    expect(build()).toBe(build());
    expect(build()).toBe("generation.run.requested:run-1:v2");
  });

  it("treats part order as part of the identity", () => {
    const a = outboxIdempotencyKey({
      eventType: eventType("a.b"),
      parts: ["x", "y"],
    });
    const b = outboxIdempotencyKey({
      eventType: eventType("a.b"),
      parts: ["y", "x"],
    });

    expect(a).not.toBe(b);
  });

  it("trims parts so incidental whitespace cannot fork the key", () => {
    expect(
      outboxIdempotencyKey({
        eventType: eventType("a.b"),
        parts: [" run-1 "],
      }),
    ).toBe("a.b:run-1");
  });

  it("refuses a key with no distinguishing part", () => {
    expect(() =>
      outboxIdempotencyKey({ eventType: eventType("a.b"), parts: [] }),
    ).toThrow(/at least one part/u);
  });

  it("refuses a blank part", () => {
    expect(() =>
      outboxIdempotencyKey({
        eventType: eventType("a.b"),
        parts: ["  "],
      }),
    ).toThrow(/blank/u);
  });

  it("refuses a part containing the separator", () => {
    // Two different part lists could otherwise produce one key, which is the
    // one thing an idempotency key may never do.
    expect(() =>
      outboxIdempotencyKey({
        eventType: eventType("a.b"),
        parts: ["run:1"],
      }),
    ).toThrow(/contains/u);
  });

  it("refuses a key the unique index could not hold", () => {
    expect(() =>
      outboxIdempotencyKey({
        eventType: eventType("a.b"),
        parts: ["x".repeat(OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH)],
      }),
    ).toThrow(/limit/u);
  });
});
