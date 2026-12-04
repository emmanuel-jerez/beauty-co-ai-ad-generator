import { describe, expect, it } from "vitest";

import {
  ASSET_DERIVATIVE_CONTENT_TYPES,
  ASSET_DERIVATIVE_KINDS,
} from "~/schemas/asset";
import { STORAGE_CONTENT_TYPES } from "~/schemas/storage";
import {
  generationOutputFileIdSchema,
  generationOutputIdSchema,
  generationWorkflowIdSchema,
} from "~/schemas/generation";

import {
  derivativePathname,
  generatedOutputPathname,
  quarantinePathname,
  STORAGE_PREFIXES,
} from "./storage-paths";

describe("storage pathname layout", () => {
  it("keeps every product prefix in one shared vocabulary", () => {
    expect(STORAGE_PREFIXES).toEqual({
      quarantine: "quarantine",
      library: "library",
      generated: "generated",
      previews: "previews",
      exports: "exports",
    });
  });

  it.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
    ["image/avif", "avif"],
    ["image/gif", "gif"],
    ["image/tiff", "tiff"],
    ["image/svg+xml", "svg"],
  ] as const)(
    "maps %s to a server-owned extension",
    (contentType, extension) => {
      expect(
        quarantinePathname("11111111-1111-4111-8111-111111111111", contentType),
      ).toBe(
        `quarantine/11111111-1111-4111-8111-111111111111/original.${extension}`,
      );
    },
  );

  it("covers every content type the shared schema allows", () => {
    expect(STORAGE_CONTENT_TYPES).toHaveLength(7);
  });
});

const ASSET_ID = "22222222-2222-4222-8222-222222222222";

/**
 * The shape `asset_derivatives_pathname_check` enforces in Postgres. Repeated
 * here so a pathname this function builds is judged against the constraint's own
 * rule rather than against another string this file made up.
 */
function derivativeCheck(kind: string): RegExp {
  return new RegExp(`^previews/${ASSET_ID}/${kind}\\.(jpg|png|webp)$`, "u");
}

describe("derivative pathname layout", () => {
  it.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ] as const)(
    "gives %s the extension its format implies",
    (contentType, extension) => {
      expect(derivativePathname(ASSET_ID, "preview", contentType)).toBe(
        `previews/${ASSET_ID}/preview.${extension}`,
      );
    },
  );

  it("satisfies the Postgres constraint for every kind and safe raster", () => {
    for (const kind of ASSET_DERIVATIVE_KINDS) {
      for (const contentType of ASSET_DERIVATIVE_CONTENT_TYPES) {
        expect(derivativePathname(ASSET_ID, kind, contentType)).toMatch(
          derivativeCheck(kind),
        );
      }
    }
  });

  it("ties the extension to the content type, which the database checks apart", () => {
    // The two columns are checked independently in Postgres, so a mismatched
    // pair is representable there; this is where it stops being reachable.
    expect(derivativePathname(ASSET_ID, "preview", "image/webp")).not.toContain(
      ".jpg",
    );
    expect(derivativePathname(ASSET_ID, "thumbnail", "image/jpeg")).toContain(
      ".jpg",
    );
  });

  it("never points anywhere but this asset's previews prefix", () => {
    for (const kind of ASSET_DERIVATIVE_KINDS) {
      expect(
        derivativePathname(ASSET_ID, kind, "image/webp").startsWith(
          `${STORAGE_PREFIXES.previews}/${ASSET_ID}/`,
        ),
      ).toBe(true);
    }
  });
});

describe("generated output pathname layout", () => {
  it.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ] as const)(
    "builds an immutable %s path with the matching extension",
    (contentType, extension) => {
      expect(
        generatedOutputPathname({
          workflowId: generationWorkflowIdSchema.parse(
            "11111111-1111-4111-8111-111111111111",
          ),
          outputId: generationOutputIdSchema.parse(
            "22222222-2222-4222-8222-222222222222",
          ),
          fileId: generationOutputFileIdSchema.parse(
            "33333333-3333-4333-8333-333333333333",
          ),
          contentType,
        }),
      ).toBe(
        `generated/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333.${extension}`,
      );
    },
  );
});
