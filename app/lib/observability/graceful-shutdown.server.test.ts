import { describe, expect, it, vi } from "vitest";

import { createSigtermHandler } from "./graceful-shutdown.server";

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("createSigtermHandler", () => {
  it("flushes Sentry, closes the pool, then exits 0", async () => {
    const exit = vi.fn();
    const flush = vi.fn().mockResolvedValue(true);
    const closeDatabase = vi.fn().mockResolvedValue(undefined);
    const log = vi.fn();

    createSigtermHandler({ exit, flush, closeDatabase, log })();
    await flushMicrotasks();

    expect(log).toHaveBeenCalledWith(
      "[server] SIGTERM received; flushing Sentry, closing the database pool, and exiting cleanly",
    );
    expect(flush).toHaveBeenCalledWith(2_000);
    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("still exits 0 when the Sentry flush rejects", async () => {
    const exit = vi.fn();
    const flush = vi.fn().mockRejectedValue(new Error("flush failed"));
    const closeDatabase = vi.fn().mockResolvedValue(undefined);

    createSigtermHandler({ exit, flush, closeDatabase, log: vi.fn() })();
    await flushMicrotasks();

    expect(exit).toHaveBeenCalledWith(0);
  });

  it("still closes the pool when the Sentry flush rejects", async () => {
    const flush = vi.fn().mockRejectedValue(new Error("flush failed"));
    const closeDatabase = vi.fn().mockResolvedValue(undefined);

    createSigtermHandler({
      exit: vi.fn(),
      flush,
      closeDatabase,
      log: vi.fn(),
    })();
    await flushMicrotasks();

    expect(closeDatabase).toHaveBeenCalledOnce();
  });

  it("still exits 0 when closing the pool rejects", async () => {
    const exit = vi.fn();
    const flush = vi.fn().mockResolvedValue(true);
    const closeDatabase = vi.fn().mockRejectedValue(new Error("pool stuck"));

    createSigtermHandler({ exit, flush, closeDatabase, log: vi.fn() })();
    await flushMicrotasks();

    expect(exit).toHaveBeenCalledWith(0);
  });

  it("does not exit before the flush settles", () => {
    const exit = vi.fn();
    const flush = vi.fn().mockReturnValue(new Promise<boolean>(() => {}));
    const closeDatabase = vi.fn().mockResolvedValue(undefined);

    createSigtermHandler({ exit, flush, closeDatabase, log: vi.fn() })();

    expect(flush).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  it("does not exit while the pool close is still within its bound", () => {
    const exit = vi.fn();
    const closeDatabase = vi.fn().mockReturnValue(new Promise<void>(() => {}));

    createSigtermHandler({
      exit,
      flush: vi.fn().mockResolvedValue(true),
      closeDatabase,
      log: vi.fn(),
    })();

    expect(closeDatabase).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });

  // The reason this module exists is to avoid being SIGKILLed for taking too
  // long, so a pool close that never returns must not be what causes it.
  it("gives up on a pool close that never settles and still exits 0", async () => {
    vi.useFakeTimers();
    try {
      const exit = vi.fn();
      const closeDatabase = vi
        .fn()
        .mockReturnValue(new Promise<void>(() => {}));

      createSigtermHandler({
        exit,
        flush: vi.fn().mockResolvedValue(true),
        closeDatabase,
        log: vi.fn(),
      })();

      await vi.advanceTimersByTimeAsync(1_999);
      expect(exit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledWith(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
