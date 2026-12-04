import { inspect } from "node:util";

import * as Redacted from "effect/Redacted";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UploadExpirationSummary } from "~/lib/storage/storage.types";

import { handleStorageExpiryCron } from "./api.cron.storage-expiry.server";

const SECRET = "a-sufficiently-long-cron-secret";
/** Stands in for the credentials a driver error carries in its own message. */
const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";
/** The handler receives the configured secret redacted, as the route hands it. */
const CONFIGURED = Redacted.make(SECRET);
const SUMMARY: UploadExpirationSummary = {
  claimed: 2,
  deleted: 2,
  confirmedUploads: 1,
  reconciledUploads: 0,
  failed: 0,
};

function request(authorization?: string): Request {
  return new Request("https://example.test/api/cron/storage-expiry", {
    headers: authorization === undefined ? {} : { authorization },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("storage expiry cron route", () => {
  it("runs the sweep for Vercel's authorized request", async () => {
    const sweep = vi.fn(() => Promise.resolve(SUMMARY));
    const response = await handleStorageExpiryCron(
      request(`Bearer ${SECRET}`),
      { secret: CONFIGURED, sweep },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: SUMMARY });
    expect(sweep).toHaveBeenCalledOnce();
  });

  it("fails closed when the cron secret is absent", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sweep = vi.fn(() => Promise.resolve(SUMMARY));
    const response = await handleStorageExpiryCron(
      request(`Bearer ${SECRET}`),
      { secret: undefined, sweep },
    );

    expect(response.status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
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

    const response = await handleStorageExpiryCron(
      request(`Bearer ${SECRET}`),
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

  it("sanitizes a failed sweep", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await handleStorageExpiryCron(
      request(`Bearer ${SECRET}`),
      {
        secret: CONFIGURED,
        sweep: () => Promise.reject(new Error("private storage detail")),
      },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      success: false,
      error: "storage expiry sweep failed",
    });
  });
});
