import { inspect } from "node:util";
import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import { parseExactCopyKeyResolver } from "./generation-env.server";

const KEY = Buffer.alloc(32, 7).toString("base64");

describe("generation exact-copy key registry", () => {
  it("resolves only configured versioned key material", () => {
    const resolver = parseExactCopyKeyResolver({
      GENERATION_EXACT_COPY_KEYS: JSON.stringify({ v1: KEY }),
    });

    expect(resolver.resolve("v1")).toEqual(
      Uint8Array.from(Buffer.alloc(32, 7)),
    );
    expect(resolver.resolve("v2")).toBeUndefined();
    expect(inspect(resolver, { depth: 5 })).not.toContain(KEY);
  });

  it.each([
    ["missing", undefined],
    ["invalid JSON", "{"],
    ["empty registry", "{}"],
    ["short key", JSON.stringify({ v1: Buffer.alloc(8).toString("base64") })],
  ])("fails closed for a %s", (_name, registry) => {
    expect(() =>
      parseExactCopyKeyResolver(
        registry === undefined ? {} : { GENERATION_EXACT_COPY_KEYS: registry },
      ),
    ).toThrow(/Invalid generation exact-copy key registry/iu);
  });
});
