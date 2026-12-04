import { describe, expect, it } from "vitest";

import {
  OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH,
  OUTBOX_PAYLOAD_MAX_BYTES,
  outboxEventTypeSchema,
  outboxIdempotencyKeySchema,
} from "~/schemas/outbox";

import { outboxEventValues } from "./outbox-event";

const KEY = outboxIdempotencyKeySchema.parse("generation.run.requested:run-1");
const TYPE = outboxEventTypeSchema.parse("generation.run.requested");

describe("outboxEventValues", () => {
  it("produces the row an enqueue inserts", () => {
    const values = outboxEventValues({
      idempotencyKey: KEY,
      eventType: TYPE,
      payload: { generationRunId: "run-1" },
    });

    expect(values).toEqual({
      idempotencyKey: KEY,
      eventType: TYPE,
      payload: { generationRunId: "run-1" },
    });
  });

  it("omits availableAt rather than passing undefined", () => {
    // The column's `now()` default is what "claimable immediately" means, and
    // an explicit undefined would not reach it.
    expect(
      Object.hasOwn(
        outboxEventValues({ idempotencyKey: KEY, eventType: TYPE }),
        "availableAt",
      ),
    ).toBe(false);
  });

  it("carries a scheduled availability through", () => {
    const availableAt = new Date("2026-09-01T00:00:00.000Z");

    expect(
      outboxEventValues({
        idempotencyKey: KEY,
        eventType: TYPE,
        availableAt,
      }).availableAt,
    ).toEqual(availableAt);
  });

  it("refuses an event type that is not a dotted namespace", () => {
    expect(() =>
      outboxEventValues({
        idempotencyKey: KEY,
        // @ts-expect-error — the runtime guard remains pinned for JavaScript callers.
        eventType: "requested",
      }),
    ).toThrow(/eventType/u);
  });

  it("refuses a key longer than the unique index can hold", () => {
    // No CHECK constraint stands behind this one, so this function is the only
    // thing enforcing it: an over-long key would fail at INSERT time, inside
    // whatever transaction the caller was midway through.
    expect(() =>
      outboxEventValues({
        // @ts-expect-error — the runtime guard remains pinned for JavaScript callers.
        idempotencyKey: "k".repeat(OUTBOX_IDEMPOTENCY_KEY_MAX_LENGTH + 1),
        eventType: TYPE,
      }),
    ).toThrow(/idempotencyKey/u);
  });

  it("refuses a payload that copies the thing instead of naming it", () => {
    expect(() =>
      outboxEventValues({
        idempotencyKey: KEY,
        eventType: TYPE,
        payload: { document: "x".repeat(OUTBOX_PAYLOAD_MAX_BYTES + 1) },
      }),
    ).toThrow(/payload/u);
  });
});
