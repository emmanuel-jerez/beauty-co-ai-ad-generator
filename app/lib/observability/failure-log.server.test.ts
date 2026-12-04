import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { logFailure } from "./failure-log.server";

/**
 * The reader half of the failure-logging contract.
 *
 * The internal programs above this already refuse to throw anything unsafe
 * (`app/lib/effect/execution-boundary.server.ts`), and these tests are the
 * second half of that: even handed an error that carries provider text on
 * `cause`, on a property, or in its stack, the log line contains none of it.
 * That is the property worth pinning, because the throwers include a Postgres
 * driver and a Blob client, and "every thrower stays careful forever" is not
 * something this repository can enforce inside `node_modules`.
 */

const SENTINEL = "postgresql://app:hunter2@db.internal:5432/neondb";

function captureErrorLog(run: () => void): string {
  const logged: Array<unknown> = [];
  const spy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: Array<unknown>) => {
      logged.push(...args);
    });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return logged.map((entry) => inspect(entry, { depth: null })).join(" ");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logFailure", () => {
  it("names the scope and says what the failure was", () => {
    const line = captureErrorLog(() => {
      logFailure({
        scope: "cron/outbox-dispatch",
        summary: "failed",
        error: new Error("The outbox could not claim due events."),
      });
    });

    expect(line).toContain("[cron/outbox-dispatch] failed:");
    expect(line).toContain("The outbox could not claim due events.");
  });

  it("logs one string, so nothing attached to the error is serialized", () => {
    // `console.error(prefix, error)` would print the stack, the cause, and any
    // property the thrower attached. Reading only the message is what makes the
    // log line independent of how careful the thrower was.
    const leaky = new Error("the sweep failed", {
      cause: new Error(`connect failed: ${SENTINEL}`),
    });
    Object.assign(leaky, { connectionString: SENTINEL });

    const line = captureErrorLog(() => {
      logFailure({
        scope: "cron/storage-expiry",
        summary: "failed",
        error: leaky,
      });
    });

    expect(line).toContain("the sweep failed");
    expect(line).not.toContain(SENTINEL);
    expect(line).not.toContain("at ");
  });

  it("truncates a message long enough to bury the line it is on", () => {
    const line = captureErrorLog(() => {
      logFailure({
        scope: "cron/outbox-dispatch",
        summary: "failed",
        error: new Error("x".repeat(900)),
      });
    });

    expect(line).toContain(`${"x".repeat(500)}…`);
    expect(line).not.toContain("x".repeat(501));
  });

  it("describes a thrown non-error without inspecting it", () => {
    // A rejected promise can carry anything. A plain string still reads
    // usefully; an object becomes its own harmless tag rather than its contents.
    expect(
      captureErrorLog(() => {
        logFailure({
          scope: "cron/outbox-dispatch",
          summary: "failed",
          error: "just a string",
        });
      }),
    ).toContain("just a string");

    const line = captureErrorLog(() => {
      logFailure({
        scope: "cron/outbox-dispatch",
        summary: "failed",
        error: { connectionString: SENTINEL },
      });
    });
    expect(line).toContain("[object Object]");
    expect(line).not.toContain(SENTINEL);
  });

  it("keeps each caller's own wording, so one reader serves them all", () => {
    // The three call-site shapes: a scheduled route, a request handler that
    // distinguishes two failures, and a driver event listener.
    const lines = [
      { scope: "storage/upload", summary: "configuration failed" },
      { scope: "storage/upload", summary: "protocol request failed" },
      { scope: "db", summary: "idle pool connection error" },
    ].map(({ scope, summary }) =>
      captureErrorLog(() => {
        logFailure({ scope, summary, error: new Error("why") });
      }),
    );

    expect(lines).toEqual([
      expect.stringContaining("[storage/upload] configuration failed: why"),
      expect.stringContaining("[storage/upload] protocol request failed: why"),
      expect.stringContaining("[db] idle pool connection error: why"),
    ]);
  });
});
