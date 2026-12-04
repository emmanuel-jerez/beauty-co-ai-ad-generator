import { describe, expect, it } from "vitest";

import { formatUtcDateTime } from "./utc-date-time";

describe("UTC date-time formatting", () => {
  it("is deterministic across server and browser time zones", () => {
    expect(formatUtcDateTime("2026-08-24T14:03:09.000Z")).toBe(
      "24 Aug 2026, 14:03 UTC",
    );
    expect(formatUtcDateTime("2026-01-01T00:00:00.000Z")).toBe(
      "1 Jan 2026, 00:00 UTC",
    );
  });

  it("does not throw on an invalid timestamp", () => {
    expect(formatUtcDateTime("not a timestamp")).toBe("unknown time");
  });
});
