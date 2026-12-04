import { inspect } from "node:util";

import * as Redacted from "effect/Redacted";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OutboxSweepSummary } from "~/lib/outbox/outbox.types";
import type { AssetProcessingDao } from "~/lib/processing/processing.types";
import { ASSET_PROCESSING_REQUESTED_EVENT_TYPE } from "~/schemas/asset";

import {
  assetProcessingOutboxWorkload,
  handleOutboxDispatchCron,
} from "./api.cron.outbox-dispatch.server";
import { ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY } from "./api.cron.outbox-dispatch.policy";

/**
 * The paths nobody exercises by hand, and the ones whose regression is a public
 * endpoint that runs database work for whoever finds the URL.
 */

const SECRET = "a-sufficiently-long-cron-secret";
/** Stands in for the credentials a driver error carries in its own message. */
const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";
/** The handler receives the configured secret redacted, as the route hands it. */
const CONFIGURED = Redacted.make(SECRET);

const EMPTY_SWEEP: OutboxSweepSummary = {
  reconciled: { requeued: 0, failed: 0 },
  dispatch: { claimed: 0, dispatched: 0, retried: 0, failed: 0 },
};

function cronRequest(authorization?: string): Request {
  return new Request("https://example.test/api/cron/outbox-dispatch", {
    headers: authorization === undefined ? {} : { authorization },
  });
}

/**
 * Deliberately `unknown`: the assertions below compare the whole body, which
 * proves the response shape rather than assuming it.
 */
async function readBody(response: Response): Promise<unknown> {
  return response.json();
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("outbox dispatch cron route", () => {
  it("runs the sweep for an authorized request", async () => {
    const sweep = vi.fn(() => Promise.resolve(EMPTY_SWEEP));

    const response = await handleOutboxDispatchCron(
      cronRequest(`Bearer ${SECRET}`),
      { secret: CONFIGURED, sweep },
    );

    expect(response.status).toBe(200);
    expect(await readBody(response)).toEqual({
      success: true,
      data: EMPTY_SWEEP,
    });
    expect(sweep).toHaveBeenCalledOnce();
  });

  it("refuses an unauthenticated request without running anything", async () => {
    const sweep = vi.fn(() => Promise.resolve(EMPTY_SWEEP));

    const response = await handleOutboxDispatchCron(cronRequest(), {
      secret: CONFIGURED,
      sweep,
    });

    expect(response.status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
  });

  it("refuses a request carrying the wrong secret", async () => {
    const sweep = vi.fn(() => Promise.resolve(EMPTY_SWEEP));

    const response = await handleOutboxDispatchCron(
      cronRequest("Bearer not-the-secret"),
      { secret: CONFIGURED, sweep },
    );

    expect(response.status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
  });

  it("refuses every request when no secret is configured", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sweep = vi.fn(() => Promise.resolve(EMPTY_SWEEP));

    const response = await handleOutboxDispatchCron(
      cronRequest(`Bearer ${SECRET}`),
      { secret: undefined, sweep },
    );

    expect(response.status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
    // Says which of the two 401s this was, because the fix is an environment
    // variable rather than a caller change.
    expect(warned).toHaveBeenCalledOnce();
    expect(await readBody(response)).toEqual({
      success: false,
      error: "CRON_SECRET is not configured",
    });
  });

  it("reports a failed sweep without explaining it to the internet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await handleOutboxDispatchCron(
      cronRequest(`Bearer ${SECRET}`),
      {
        secret: CONFIGURED,
        sweep: () =>
          Promise.reject(
            new Error("connection to db.internal:5432 refused for user app"),
          ),
      },
    );

    expect(response.status).toBe(500);
    const body = await readBody(response);
    expect(body).toEqual({ success: false, error: "outbox dispatch failed" });
  });

  it("logs the real failure for an operator", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await handleOutboxDispatchCron(cronRequest(`Bearer ${SECRET}`), {
      secret: CONFIGURED,
      sweep: () => Promise.reject(new Error("connection refused")),
    });

    expect(String(logged.mock.calls[0]?.[0] ?? "")).toContain(
      "connection refused",
    );
  });

  it("logs nothing a failed sweep attached to what it threw", async () => {
    // The sweep boundary already refuses to throw provider data
    // (app/lib/effect/execution-boundary.server.ts). This is the other half:
    // handed an error that carries some anyway, the route's log line still
    // contains none of it.
    const leaky = new Error("the sweep failed", {
      cause: new Error(`connect failed: ${SENTINEL}`),
    });
    Object.assign(leaky, { connectionString: SENTINEL });
    const logged: Array<unknown> = [];
    vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
      logged.push(...args);
    });

    const response = await handleOutboxDispatchCron(
      cronRequest(`Bearer ${SECRET}`),
      {
        secret: CONFIGURED,
        sweep: () => Promise.reject(leaky),
      },
    );

    expect(response.status).toBe(500);
    expect(
      logged.map((entry) => inspect(entry, { depth: null })).join(" "),
    ).not.toContain(SENTINEL);
  });

  it("tells caches to keep nothing", async () => {
    const response = await handleOutboxDispatchCron(cronRequest(), {
      secret: CONFIGURED,
      sweep: () => Promise.resolve(EMPTY_SWEEP),
    });

    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("the asset-processing workload", () => {
  function assetProcessingDao(): AssetProcessingDao {
    return {
      claimForProcessing: vi.fn(),
      recordProcessed: vi.fn(),
      recordRejected: vi.fn(),
    };
  }

  it("claims only the asset event type with the complete workload budget", () => {
    const workload = assetProcessingOutboxWorkload({
      assetProcessing: assetProcessingDao(),
    });

    expect(workload.eventTypes).toEqual([
      ASSET_PROCESSING_REQUESTED_EVENT_TYPE,
    ]);
    expect({
      claimLimit: workload.claimLimit,
      concurrency: workload.concurrency,
      consumerAttemptTimeoutMs: workload.consumerAttemptTimeoutMs,
      inProcessConsumerRetries: workload.inProcessConsumerRetries,
    }).toEqual({
      claimLimit: ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.claimLimit,
      concurrency: ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch.concurrency,
      consumerAttemptTimeoutMs:
        ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch
          .consumerAttemptTimeoutMs,
      inProcessConsumerRetries:
        ASSET_PROCESSING_OUTBOX_WORKLOAD_POLICY.dispatch
          .inProcessConsumerRetries,
    });
    expect(workload.consumer).toBeTypeOf("function");
  });

  it("builds without reaching a database or a storage credential", () => {
    // The registry is constructed on every invocation of a public route, so it
    // has to be free: the DAO is closures over a pool, and storage is resolved
    // only when an event actually arrives.
    const dao = assetProcessingDao();

    assetProcessingOutboxWorkload({ assetProcessing: dao });

    expect(dao.claimForProcessing).not.toHaveBeenCalled();
  });
});
