import { describe, expect, it } from "vitest";

import { isTransportFailure } from "./transport-errors.server";

describe("recognizing a failure that never reached the other end", () => {
  it("recognizes what fetch itself rejects with", () => {
    expect(
      isTransportFailure(
        new TypeError("fetch failed", { cause: new Error("ECONNRESET") }),
      ),
    ).toBe(true);
    expect(isTransportFailure(new TypeError("terminated"))).toBe(true);
    expect(isTransportFailure(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("recognizes a socket that ended before an answer arrived", () => {
    const failure = new Error("read ECONNRESET");
    Reflect.set(failure, "code", "ECONNRESET");

    expect(isTransportFailure(failure)).toBe(true);
  });

  it("recognizes a request this process gave up on", () => {
    const aborted = new Error("The operation was aborted");
    aborted.name = "AbortError";
    const timedOut = new Error("The operation timed out");
    timedOut.name = "TimeoutError";

    expect(isTransportFailure(aborted)).toBe(true);
    expect(isTransportFailure(timedOut)).toBe(true);
  });

  it("recognizes an undici error by its attached cause", () => {
    expect(
      isTransportFailure(
        new TypeError("something undici says", {
          cause: new Error("UND_ERR_SOCKET"),
        }),
      ),
    ).toBe(true);
  });

  it("leaves a mistake in this repository as a mistake", () => {
    // The whole point of the narrowness: these have to stay defects, or a
    // programming error gets filed as something worth retrying.
    expect(isTransportFailure(new TypeError("x is not a function"))).toBe(
      false,
    );
    expect(
      isTransportFailure(
        new TypeError("Cannot read properties of undefined (reading 'a')"),
      ),
    ).toBe(false);
    expect(isTransportFailure(new Error("an ordinary failure"))).toBe(false);
    expect(isTransportFailure(new RangeError("out of range"))).toBe(false);
  });

  it("ignores anything that is not an error at all", () => {
    expect(isTransportFailure("fetch failed")).toBe(false);
    expect(isTransportFailure(undefined)).toBe(false);
    expect(isTransportFailure({ code: "ECONNRESET" })).toBe(false);
  });

  it("does not treat an unrelated system code as transport trouble", () => {
    const failure = new Error("permission denied");
    Reflect.set(failure, "code", "EACCES");

    expect(isTransportFailure(failure)).toBe(false);
  });
});
