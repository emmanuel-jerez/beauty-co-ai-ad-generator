import { describe, expect, it, vi } from "vitest";

import { imageRepresentationIdSchema } from "~/schemas/image-representation";

import type { GenerationLibrarySearchDependencies } from "./search.server";
import { searchGenerationLibraryWithDependencies } from "./search.server";

const SIGNAL = new AbortController().signal;
const ASSET_ONE = "11111111-1111-4111-8111-111111111111";
const ASSET_TWO = "22222222-2222-4222-8222-222222222222";

function dependencies(): GenerationLibrarySearchDependencies {
  return {
    search: vi.fn(async () => [
      {
        assetId: ASSET_ONE,
        representationId: imageRepresentationIdSchema.parse(
          "33333333-3333-4333-8333-333333333333",
        ),
        sourceChecksumSha256: "ab".repeat(32),
        score: 0.9,
      },
      {
        assetId: ASSET_TWO,
        representationId: imageRepresentationIdSchema.parse(
          "44444444-4444-4444-8444-444444444444",
        ),
        sourceChecksumSha256: "cd".repeat(32),
        score: null,
      },
    ]),
    loadNames: vi.fn(async () => [{ id: ASSET_ONE, name: "Named source.png" }]),
  };
}

describe("generation Library search adapter", () => {
  it("validates the bounded query and joins only reauthorized asset names", async () => {
    const deps = dependencies();

    await expect(
      searchGenerationLibraryWithDependencies(
        { query: "  barrier routine  ", maxResults: 7 },
        SIGNAL,
        deps,
      ),
    ).resolves.toEqual([
      expect.objectContaining({ assetId: ASSET_ONE, name: "Named source.png" }),
      expect.objectContaining({
        assetId: ASSET_TWO,
        name: "Approved reference",
      }),
    ]);
    expect(deps.search).toHaveBeenCalledWith({
      query: { query: "barrier routine", maxResults: 7 },
      signal: SIGNAL,
    });
    expect(deps.loadNames).toHaveBeenCalledWith([ASSET_ONE, ASSET_TWO]);
  });

  it("does not issue a name query for an empty authorized result", async () => {
    const deps = dependencies();
    vi.mocked(deps.search).mockResolvedValueOnce([]);

    await expect(
      searchGenerationLibraryWithDependencies(
        { query: "barrier routine", maxResults: 7 },
        SIGNAL,
        deps,
      ),
    ).resolves.toEqual([]);
    expect(deps.loadNames).not.toHaveBeenCalled();
  });

  it("rejects an unbounded or blank query before provider work", async () => {
    const deps = dependencies();

    await expect(
      searchGenerationLibraryWithDependencies(
        { query: "", maxResults: 1_000 },
        SIGNAL,
        deps,
      ),
    ).rejects.toBeDefined();
    expect(deps.search).not.toHaveBeenCalled();
  });
});
