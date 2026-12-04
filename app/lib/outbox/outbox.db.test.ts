import { randomUUID } from "node:crypto";

import { eq, like, sql } from "drizzle-orm";
import * as Effect from "effect/Effect";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDatabase } from "~/lib/db/client.server";
import type { OutboxEvent } from "~/lib/db/db.types";
import { outboxEvents, users } from "~/lib/db/schema";
import {
  outboxEventTypeSchema,
  outboxIdempotencyKeySchema,
  type OutboxEventId,
  type OutboxEventType,
  type OutboxIdempotencyKey,
} from "~/schemas/outbox";
import { expectConstraintViolation } from "../../../tests/db/constraint-violations";

import { dispatchOutboxBatch, runOutboxSweep } from "./dispatcher.server";
import { outboxIdempotencyKey } from "./idempotency";
import { OutboxConsumerError } from "./outbox-errors.server";
import { createOutboxDao, enqueueOutboxEvent } from "./outbox.server";
import type { OutboxDao, OutboxWorkloadPolicy } from "./outbox.types";

/**
 * What this suite is for: the two guarantees no unit test can make.
 *
 * That a business write and its outbox row commit together or not at all
 * (invariant 9) — provable only by rolling a real transaction back. And that
 * two dispatchers running at once divide the backlog instead of both taking the
 * same row — provable only by racing two real connections against
 * `SELECT … FOR UPDATE SKIP LOCKED`. The dispatch loop's *decisions* live in
 * `dispatcher.server.test.ts`, against a fake, where a consumer can be made to
 * fail on command.
 *
 * Every identifier this file writes starts with the reserved `db_test` prefix:
 * the event type namespaces the idempotency key, so both columns the sweep
 * looks at carry it. Real rows carry product namespaces, so the two cannot
 * overlap, and `scripts/db-test-sweep.ts` clears the reserved one before each
 * run in case a previous run was killed mid-test.
 */
const RESERVED_PREFIX = "db_test";

/** Matches the reserved prefix; `\_` keeps `_` literal for LIKE. */
const RESERVED_PATTERN = "db\\_test%";

const db = getDatabase();
const dao: OutboxDao = createOutboxDao(db);

function workloadPolicy(
  eventType: OutboxEventType,
  overrides: Partial<OutboxWorkloadPolicy> = {},
): OutboxWorkloadPolicy {
  return {
    eventTypes: [eventType],
    claimLimit: 50,
    concurrency: 1,
    consumerAttemptTimeoutMs: 135_000,
    inProcessConsumerRetries: 1,
    ...overrides,
  };
}

/** A reserved event type, unique per test, so suites cannot see each other. */
function reservedEventType(label: string): OutboxEventType {
  return outboxEventTypeSchema.parse(
    `${RESERVED_PREFIX}.${label}.${randomUUID().replace(/-/gu, "_")}`,
  );
}

function idempotencyKey(value: string): OutboxIdempotencyKey {
  return outboxIdempotencyKeySchema.parse(value);
}

async function enqueue(
  eventType: OutboxEventType,
  part: string,
  overrides: { readonly availableAt?: Date } = {},
): Promise<OutboxEvent> {
  const result = await db.transaction((tx) =>
    enqueueOutboxEvent(tx, {
      idempotencyKey: outboxIdempotencyKey({ eventType, parts: [part] }),
      eventType,
      payload: { part },
      ...(overrides.availableAt === undefined
        ? {}
        : { availableAt: overrides.availableAt }),
    }),
  );

  if (result.status !== "enqueued") {
    throw new Error(`expected to enqueue ${part}, got ${result.status}`);
  }
  return result.event;
}

async function readEvent(id: OutboxEventId): Promise<OutboxEvent> {
  const rows = await db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.id, id));
  const row = rows[0];
  if (row === undefined) throw new Error(`no outbox row ${id}`);
  return row;
}

async function claimable(eventType: OutboxEventType): Promise<OutboxEvent[]> {
  return dao.claimDueEvents({ eventTypes: [eventType], limit: 50 });
}

// Every test starts from an empty reserved queue. Claims are fenced by the
// explicit reserved event types each test registers, so non-test work stays
// pending even if it shares the development database.
beforeEach(async () => {
  await db
    .delete(outboxEvents)
    .where(like(outboxEvents.idempotencyKey, RESERVED_PATTERN));
});

afterAll(async () => {
  await db
    .delete(outboxEvents)
    .where(like(outboxEvents.idempotencyKey, RESERVED_PATTERN));
  await db.delete(users).where(like(users.clerkUserId, RESERVED_PATTERN));
});

describe("a business write and its outbox event commit together", () => {
  it("leaves no outbox row when the transaction rolls back", async () => {
    // The whole reason the outbox exists: an instruction that survives a failed
    // business write is an effect nobody asked for.
    const eventType = reservedEventType("rolled_back");
    const clerkUserId = `${RESERVED_PREFIX}_outbox_${randomUUID()}`;

    await expect(
      db.transaction(async (tx) => {
        await tx
          .insert(users)
          .values({ clerkUserId, email: `${clerkUserId}@example.test` });
        await enqueueOutboxEvent(tx, {
          idempotencyKey: outboxIdempotencyKey({
            eventType,
            parts: [clerkUserId],
          }),
          eventType,
        });
        tx.rollback();
      }),
    ).rejects.toThrow();

    const events = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, eventType));
    const people = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.clerkUserId, clerkUserId));

    expect(events[0]?.count).toBe(0);
    expect(people[0]?.count).toBe(0);
  });

  it("refuses a plain database handle, at compile time", () => {
    // The structural half of invariant 9, and the only half no runtime test can
    // reach: `enqueueOutboxEvent` takes a `DatabaseTransaction`, so passing the
    // pool is a type error rather than a silently non-atomic write. `pnpm
    // typecheck` is the assertion — it fails if the directive below stops
    // suppressing a real error, which is what a Drizzle upgrade or a refactor of
    // `DatabaseTransaction` could quietly cause with every other test still
    // green. The call is deliberately never made.
    const neverCalled = (): unknown =>
      enqueueOutboxEvent(
        // @ts-expect-error -- a Database is not a DatabaseTransaction, by design
        db,
        {
          idempotencyKey: idempotencyKey(`${RESERVED_PREFIX}.compile_time`),
          eventType: outboxEventTypeSchema.parse(
            `${RESERVED_PREFIX}.compile_time`,
          ),
        },
      );

    expect(neverCalled).toBeTypeOf("function");
  });

  it("rejects a malformed event before it reaches Postgres", async () => {
    // Proves the validation gate is wired into the write path, not merely
    // present beside it — `outbox-event.test.ts` owns the rules themselves.
    await expect(
      db.transaction((tx) =>
        enqueueOutboxEvent(tx, {
          // @ts-expect-error — malformed JavaScript input must still fail at runtime.
          idempotencyKey: `${RESERVED_PREFIX}.unnamespaced`,
          // @ts-expect-error — malformed JavaScript input must still fail at runtime.
          eventType: "unnamespaced",
        }),
      ),
    ).rejects.toThrow(/Invalid outbox event/u);
  });

  it("reports a repeated idempotency key instead of aborting the caller", async () => {
    // A duplicate is what a retried request is supposed to produce. Raising
    // would roll back a business write that was, in fact, fine.
    const eventType = reservedEventType("duplicate");
    const idempotencyKey = outboxIdempotencyKey({
      eventType,
      parts: ["once"],
    });

    const first = await db.transaction((tx) =>
      enqueueOutboxEvent(tx, { idempotencyKey, eventType }),
    );
    const second = await db.transaction((tx) =>
      enqueueOutboxEvent(tx, { idempotencyKey, eventType }),
    );

    expect(first.status).toBe("enqueued");
    expect(second).toEqual({ status: "duplicate", idempotencyKey });

    const rows = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, eventType));
    expect(rows[0]?.count).toBe(1);
  });
});

describe("claiming", () => {
  it("takes ownership and consumes an attempt", async () => {
    const eventType = reservedEventType("claim");
    const enqueued = await enqueue(eventType, "a");

    expect(enqueued.status).toBe("pending");
    expect(enqueued.attempts).toBe(0);

    const claimed = await claimable(eventType);

    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.status).toBe("dispatching");
    expect(claimed[0]?.attempts).toBe(1);
    expect(claimed[0]?.claimedAt).toBeInstanceOf(Date);
  });

  it("leaves an event scheduled for later alone", async () => {
    const eventType = reservedEventType("scheduled");
    await enqueue(eventType, "later", {
      availableAt: new Date(Date.now() + 60 * 60 * 1_000),
    });

    expect(await claimable(eventType)).toHaveLength(0);
  });

  it("leaves a newer producer's unknown event pending until its consumer deploys", async () => {
    const oldType = reservedEventType("rolling_old");
    const newType = reservedEventType("rolling_new");
    const unknown = await enqueue(newType, "older-unknown", {
      availableAt: new Date(Date.now() - 60_000),
    });
    const known = await enqueue(oldType, "known", {
      availableAt: new Date(Date.now() - 30_000),
    });

    const oldDeployment = await dao.claimDueEvents({
      eventTypes: [oldType],
      limit: 1,
    });

    expect(oldDeployment.map((event) => event.id)).toEqual([known.id]);
    const parked = await readEvent(unknown.id);
    expect(parked.status).toBe("pending");
    expect(parked.attempts).toBe(0);
    expect(parked.claimedAt).toBeNull();

    const newDeployment = await dao.claimDueEvents({
      eventTypes: [newType],
      limit: 1,
    });

    expect(newDeployment.map((event) => event.id)).toEqual([unknown.id]);
    expect(newDeployment[0]?.attempts).toBe(1);
  });

  it("preserves due order inside an event-type-filtered claim", async () => {
    const eventType = reservedEventType("ordered");
    const later = await enqueue(eventType, "later", {
      availableAt: new Date(Date.now() - 30_000),
    });
    const earlier = await enqueue(eventType, "earlier", {
      availableAt: new Date(Date.now() - 60_000),
    });

    const claimed = await dao.claimDueEvents({
      eventTypes: [eventType],
      limit: 2,
    });

    expect(claimed.map((event) => event.id)).toEqual([earlier.id, later.id]);
  });

  it("never hands one event to two dispatchers", async () => {
    // The property `FOR UPDATE SKIP LOCKED` exists for, and the one a fake DAO
    // cannot vouch for.
    const eventType = reservedEventType("concurrent");
    for (const part of ["a", "b", "c", "d", "e", "f"]) {
      await enqueue(eventType, part);
    }

    const [first, second] = await Promise.all([
      dao.claimDueEvents({ eventTypes: [eventType], limit: 3 }),
      dao.claimDueEvents({ eventTypes: [eventType], limit: 3 }),
    ]);

    const mine = [...first, ...second].filter(
      (event) => event.eventType === eventType,
    );
    const ids = mine.map((event) => event.id);

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it("gives independent event types their own claim capacity", async () => {
    const slowType = reservedEventType("isolated_slow");
    const fastType = reservedEventType("isolated_fast");
    for (const part of ["a", "b", "c"]) {
      await enqueue(slowType, `slow-${part}`);
      await enqueue(fastType, `fast-${part}`);
    }

    const [slow, fast] = await Promise.all([
      dao.claimDueEvents({ eventTypes: [slowType], limit: 1 }),
      dao.claimDueEvents({ eventTypes: [fastType], limit: 3 }),
    ]);

    expect(slow).toHaveLength(1);
    expect(slow.every((event) => event.eventType === slowType)).toBe(true);
    expect(fast).toHaveLength(3);
    expect(fast.every((event) => event.eventType === fastType)).toBe(true);
  });
});

describe("reporting an outcome", () => {
  it("marks a delivered event dispatched, once", async () => {
    const eventType = reservedEventType("dispatched");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");

    await dao.markDispatched({ id: claimed.id });
    const after = await readEvent(claimed.id);

    expect(after.status).toBe("dispatched");
    expect(after.dispatchedAt).toBeInstanceOf(Date);

    // A second report from a dispatcher that no longer holds the claim is a
    // no-op rather than a resurrection.
    await dao.markRetry({
      id: claimed.id,
      error: "late report",
      availableAt: new Date(),
    });
    expect((await readEvent(claimed.id)).status).toBe("dispatched");
  });

  it("returns a retried event to the queue, claimable later", async () => {
    const eventType = reservedEventType("retried");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");

    await dao.markRetry({
      id: claimed.id,
      error: "provider timed out",
      availableAt: new Date(Date.now() + 60 * 60 * 1_000),
    });

    const after = await readEvent(claimed.id);
    expect(after.status).toBe("pending");
    expect(after.lastError).toBe("provider timed out");
    expect(await claimable(eventType)).toHaveLength(0);
  });

  it("keeps the reason on a terminal failure", async () => {
    const eventType = reservedEventType("failed");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");

    await dao.markFailed({
      id: claimed.id,
      error: "permanently broken",
      now: new Date(),
    });

    const after = await readEvent(claimed.id);
    expect(after.status).toBe("failed");
    expect(after.lastError).toBe("permanently broken");
  });

  it("rolls back terminal outbox state when its business projection cannot commit", async () => {
    const eventType = reservedEventType("terminal_projection_atomicity");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");
    const projectedDao = createOutboxDao(db, {
      projectTerminalFailure: () =>
        Promise.reject(new Error("business projection did not commit")),
    });

    await expect(
      projectedDao.markFailed({
        id: claimed.id,
        error: "permanently broken",
        now: new Date(),
      }),
    ).rejects.toThrow("business projection did not commit");

    const after = await readEvent(claimed.id);
    expect(after.status).toBe("dispatching");
    expect(after.lastError).toBeNull();
  });
});

describe("reconciling abandoned claims", () => {
  it("requeues an event whose dispatcher died with budget left", async () => {
    const eventType = reservedEventType("abandoned");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");

    const summary = await dao.releaseStalledClaims({
      eventTypes: [eventType],
      claimedBefore: new Date(Date.now() + 1_000),
      maxAttempts: 5,
      now: new Date(),
    });

    expect(summary.requeued).toBeGreaterThanOrEqual(1);
    expect((await readEvent(claimed.id)).status).toBe("pending");
  });

  it("fails an event that has already used its budget", async () => {
    // A poisoned event that kills its dispatcher every time must become
    // terminal, or the sweep hands it back forever.
    const eventType = reservedEventType("poisoned");
    const [claimed] = await enqueue(eventType, "a").then(() =>
      claimable(eventType),
    );
    if (claimed === undefined) throw new Error("expected a claimed event");

    const summary = await dao.releaseStalledClaims({
      eventTypes: [eventType],
      claimedBefore: new Date(Date.now() + 1_000),
      maxAttempts: 1,
      now: new Date(),
    });

    expect(summary.failed).toBeGreaterThanOrEqual(1);
    const after = await readEvent(claimed.id);
    expect(after.status).toBe("failed");
    expect(after.lastError).toContain("never reported an outcome");
  });

  it("leaves another workload's abandoned claim untouched", async () => {
    const ownType = reservedEventType("reconciliation_boundary");
    const foreignType = reservedEventType("foreign_reconciliation");
    const foreignRows = await db
      .insert(outboxEvents)
      .values({
        idempotencyKey: idempotencyKey(
          `${RESERVED_PREFIX}.foreign_stalled.${randomUUID()}`,
        ),
        // Still use the repository's reserved test namespace. The different
        // type is what makes this row foreign to the workload being swept;
        // the SQL boundary is exact and does not depend on a product prefix.
        eventType: foreignType,
        status: "dispatching",
        attempts: 1,
        claimedAt: new Date(Date.now() - 60_000),
      })
      .returning();
    const foreign = foreignRows[0];
    if (foreign === undefined) throw new Error("expected a foreign claim");

    const summary = await dao.releaseStalledClaims({
      eventTypes: [ownType],
      claimedBefore: new Date(Date.now() + 1_000),
      maxAttempts: 1,
      now: new Date(),
    });

    expect(summary).toEqual({ requeued: 0, failed: 0 });
    const unchanged = await readEvent(foreign.id);
    expect(unchanged.status).toBe("dispatching");
    expect(unchanged.attempts).toBe(1);
    expect(unchanged.lastError).toBeNull();
  });
});

describe("dispatching against a real queue", () => {
  it("delivers each event exactly once across two concurrent sweeps", async () => {
    const eventType = reservedEventType("exactly_once");
    for (const part of ["a", "b", "c", "d"]) {
      await enqueue(eventType, part);
    }

    const delivered: string[] = [];
    const consumer = (event: OutboxEvent): Effect.Effect<void> => {
      if (event.eventType === eventType) delivered.push(event.id);
      return Effect.succeed(undefined);
    };

    await Promise.all([
      dispatchOutboxBatch(dao, {
        ...workloadPolicy(eventType, { claimLimit: 4 }),
        consumer,
        now: new Date(),
      }),
      dispatchOutboxBatch(dao, {
        ...workloadPolicy(eventType, { claimLimit: 4 }),
        consumer,
        now: new Date(),
      }),
    ]);

    expect(delivered).toHaveLength(4);
    expect(new Set(delivered).size).toBe(4);
  });

  it("retries a rejected event and leaves its neighbour dispatched", async () => {
    const eventType = reservedEventType("mixed");
    const bad = await enqueue(eventType, "bad");
    const good = await enqueue(eventType, "good");
    vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await dispatchOutboxBatch(dao, {
      ...workloadPolicy(eventType),
      consumer: (event: OutboxEvent) =>
        event.id === bad.id
          ? Effect.fail(
              new OutboxConsumerError({
                classification: "transient",
                eventId: event.id,
                eventType: event.eventType,
                message: "provider timed out",
              }),
            )
          : Effect.succeed(undefined),
      now: new Date(),
    });

    expect(summary.dispatched).toBeGreaterThanOrEqual(1);
    expect((await readEvent(good.id)).status).toBe("dispatched");
    const retried = await readEvent(bad.id);
    expect(retried.status).toBe("pending");
    expect(retried.lastError).toBe("provider timed out");
    vi.restoreAllMocks();
  });
});

describe("the scheduled sweep", () => {
  it("recovers abandoned claims and drains the queue in one pass", async () => {
    // What the cron route actually runs, wired to the real DAO. The unit tests
    // prove the loop's decisions against a fake; this proves the wiring.
    const eventType = reservedEventType("sweep");
    const enqueued = await enqueue(eventType, "a");
    const delivered: string[] = [];

    const summary = await runOutboxSweep(db, {
      ...workloadPolicy(eventType),
      consumer: (event: OutboxEvent) => {
        delivered.push(event.id);
        return Effect.succeed(undefined);
      },
    });

    expect(summary.reconciled).toEqual({ requeued: 0, failed: 0 });
    expect(summary.dispatch.dispatched).toBe(1);
    expect(delivered).toEqual([enqueued.id]);
    expect((await readEvent(enqueued.id)).status).toBe("dispatched");
  });
});

describe("outbox_events constraints", () => {
  it("refuses a status outside the vocabulary", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_status.${randomUUID()}`,
          ),
          eventType: reservedEventType("bad_status"),
          status: "queued",
        }),
      "outbox_events_status_check",
    );
  });

  it("refuses an event type that is not a dotted namespace", async () => {
    await expectConstraintViolation(
      () =>
        // @ts-expect-error — this database test deliberately crosses the type guard.
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_type.${randomUUID()}`,
          ),
          eventType: "requested",
        }),
      "outbox_events_event_type_check",
    );
  });

  it("refuses a dispatched row with no dispatch time", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_dispatch.${randomUUID()}`,
          ),
          eventType: reservedEventType("bad_dispatch"),
          status: "dispatched",
        }),
      "outbox_events_dispatched_check",
    );
  });

  it("refuses a claimed row that does not know when it was claimed", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_claim.${randomUUID()}`,
          ),
          eventType: reservedEventType("bad_claim"),
          status: "dispatching",
        }),
      "outbox_events_claimed_check",
    );
  });

  it("refuses a terminal failure that does not say why", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_failure.${randomUUID()}`,
          ),
          eventType: reservedEventType("bad_failure"),
          status: "failed",
        }),
      "outbox_events_failed_check",
    );
  });

  it("refuses a negative attempt count", async () => {
    await expectConstraintViolation(
      () =>
        db.insert(outboxEvents).values({
          idempotencyKey: idempotencyKey(
            `${RESERVED_PREFIX}.bad_attempts.${randomUUID()}`,
          ),
          eventType: reservedEventType("bad_attempts"),
          attempts: -1,
        }),
      "outbox_events_attempts_check",
    );
  });
});
