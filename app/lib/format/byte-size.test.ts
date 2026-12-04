import { describe, expect, it } from "vitest";

import { formatByteSize } from "./byte-size";

describe("formatByteSize", () => {
  it("keeps small counts in whole bytes", () => {
    expect(formatByteSize(0)).toBe("0 bytes");
    expect(formatByteSize(999)).toBe("999 bytes");
  });

  it("uses the binary units every storage ceiling is written in", () => {
    expect(formatByteSize(1024)).toBe("1 KiB");
    expect(formatByteSize(25 * 1024 * 1024)).toBe("25 MiB");
    expect(formatByteSize(3 * 1024 * 1024 * 1024)).toBe("3 GiB");
  });

  it("shows one decimal for an in-between size", () => {
    expect(formatByteSize(1_500_000)).toBe("1.4 MiB");
  });

  it("stops at the largest unit it knows", () => {
    expect(formatByteSize(4096 * 1024 * 1024 * 1024)).toBe("4096 GiB");
  });

  it("refuses to invent a size for a value that is not one", () => {
    expect(formatByteSize(-1)).toBe("unknown size");
    expect(formatByteSize(Number.NaN)).toBe("unknown size");
  });
});
