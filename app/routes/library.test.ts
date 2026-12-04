import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ApprovedLibraryReference,
  AssetLibraryDao,
  LibraryReviewCandidate,
  UploadedAsset,
} from "~/lib/assets/assets.types";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { STORAGE_PREVIEW_GRANT_TTL_MS } from "~/lib/storage/storage-policy";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type { BlobGateway } from "~/lib/storage/storage.types";
import { derivativePathnameSchema } from "~/schemas/storage";

import {
  INGESTION_PAGE_SIZE,
  LIBRARY_PAGE_SIZE,
  loadLibraryPage,
  REVIEW_QUEUE_PAGE_SIZE,
  type LibraryPageDeps,
} from "./library.loader.server";

const AUTH: AccessAuthContext = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "ada@example.com",
  displayName: "Ada Lovelace",
  scopes: ["creator"],
  clerkUserId: "user_123",
  clerkSessionId: "sess_123",
};

const POLICY: StoragePolicy = {
  allowedContentTypes: ["image/png", "image/webp"],
  maximumUploadSizeInBytes: 1024,
  quarantineTtlMs: 60_000,
};

const NOW = new Date("2026-08-24T14:03:09.000Z");

function uploaded(overrides: Partial<UploadedAsset>): UploadedAsset {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    originalFilename: "hero.png",
    sizeInBytes: 4096,
    processingStatus: "ready",
    processingRejectionReason: null,
    referenceStatus: "candidate",
    createdAt: new Date("2026-08-24T13:00:00.000Z"),
    thumbnail: {
      pathname: derivativePathnameSchema.parse(
        "previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp",
      ),
      contentType: "image/webp",
      pixelWidth: 320,
      pixelHeight: 240,
    },
    ...overrides,
  };
}

function gatewayStub(): {
  readonly gateway: BlobGateway;
  readonly createReadGrant: ReturnType<typeof vi.fn>;
} {
  const createReadGrant = vi.fn(async (pathname: string) => ({
    url: `https://store.private.blob.vercel-storage.com/${pathname}?signed`,
    validUntil: 0,
  }));
  const gateway = {
    issueUploadToken: vi.fn(),
    createReadGrant,
    head: vi.fn(),
    headIfExists: vi.fn(),
    readBytes: vi.fn(),
    writeBytes: vi.fn(),
    delete: vi.fn(),
  } satisfies Record<keyof BlobGateway, unknown>;
  return { gateway, createReadGrant };
}

function deps(
  rows: readonly UploadedAsset[],
  overrides: Partial<LibraryPageDeps> = {},
): LibraryPageDeps {
  const dao: AssetLibraryDao = {
    listUploadedBy: vi.fn(async () => [...rows]),
    listReviewCandidates: vi.fn(async () => []),
    listApprovedReferences: vi.fn(async () => []),
  };
  const { gateway } = gatewayStub();
  return {
    auth: AUTH,
    dao,
    policy: POLICY,
    blob: () => gateway,
    now: NOW,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("reference library loader", () => {
  // Invariant 6: authorization is a server-side read of the verified session,
  // and the listing is scoped by Neon's UUID for that person — never by
  // anything the browser could supply.
  it("asks only for the signed-in person's own uploads", async () => {
    const page = deps([]);

    await loadLibraryPage(page);

    expect(page.dao.listUploadedBy).toHaveBeenCalledWith({
      uploaderUserId: AUTH.userId,
      limit: INGESTION_PAGE_SIZE,
    });
    expect(page.dao.listApprovedReferences).toHaveBeenCalledWith({
      limit: LIBRARY_PAGE_SIZE,
    });
    expect(page.dao.listReviewCandidates).not.toHaveBeenCalled();
  });

  it("loads the global review queue only for a reviewer", async () => {
    const candidate: LibraryReviewCandidate = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      originalFilename: "candidate.png",
      sizeInBytes: 2048,
      createdAt: new Date("2026-08-23T13:00:00.000Z"),
      owner: { displayName: "Grace Hopper", email: "grace@example.com" },
      thumbnail: null,
    };
    const page = deps([], {
      auth: { ...AUTH, scopes: ["reviewer"] },
      dao: {
        listUploadedBy: vi.fn(async () => []),
        listApprovedReferences: vi.fn(async () => []),
        listReviewCandidates: vi.fn(async () => [candidate]),
      },
    });

    const data = await loadLibraryPage(page);

    expect(page.dao.listReviewCandidates).toHaveBeenCalledWith({
      limit: REVIEW_QUEUE_PAGE_SIZE,
    });
    expect(data.review).toEqual({
      canReview: true,
      candidates: [
        {
          id: candidate.id,
          filename: "candidate.png",
          uploadedAt: "2026-08-23T13:00:00.000Z",
          sizeInBytes: 2048,
          owner: candidate.owner,
          preview: null,
        },
      ],
    });
  });

  it("returns approved references to every authorized employee", async () => {
    const reference: ApprovedLibraryReference = {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      originalFilename: "approved.png",
      sizeInBytes: 8192,
      createdAt: new Date("2026-08-22T13:00:00.000Z"),
      approvedAt: new Date("2026-08-24T12:00:00.000Z"),
      aiReadiness: "failed",
      owner: { displayName: null, email: "owner@example.com" },
      thumbnail: null,
    };
    const page = deps([], {
      dao: {
        listUploadedBy: vi.fn(async () => []),
        listReviewCandidates: vi.fn(async () => []),
        listApprovedReferences: vi.fn(async () => [reference]),
      },
    });

    const data = await loadLibraryPage(page);

    expect(data.approvedReferences).toEqual([
      {
        id: reference.id,
        filename: "approved.png",
        approvedAt: "2026-08-24T12:00:00.000Z",
        aiReadiness: "failed",
        sizeInBytes: 8192,
        owner: reference.owner,
        preview: null,
      },
    ]);
  });

  it("reports each asset's lifecycle state and upload facts", async () => {
    const data = await loadLibraryPage(
      deps([
        uploaded({
          processingStatus: "rejected",
          processingRejectionReason: "The file is not a supported image.",
          referenceStatus: "none",
          thumbnail: null,
        }),
      ]),
    );

    expect(data.assets).toEqual([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        filename: "hero.png",
        uploadedAt: "2026-08-24T13:00:00.000Z",
        sizeInBytes: 4096,
        processingStatus: "rejected",
        rejectionReason: "The file is not a supported image.",
        referenceStatus: "none",
        preview: null,
      },
    ]);
  });

  it("restates the deployment's own upload policy for the picker", async () => {
    const data = await loadLibraryPage(deps([]));

    expect(data.upload).toEqual({
      allowedContentTypes: POLICY.allowedContentTypes,
      maximumSizeInBytes: POLICY.maximumUploadSizeInBytes,
    });
  });

  // Invariant 7: a preview is reached through a short-lived URL for one exact
  // pathname, and that pathname is always a derivative the sandbox re-encoded.
  it("signs one short-lived URL per derivative", async () => {
    const { gateway, createReadGrant } = gatewayStub();

    const data = await loadLibraryPage(
      deps([uploaded({})], { blob: () => gateway }),
    );

    expect(createReadGrant).toHaveBeenCalledExactlyOnceWith(
      "previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp",
      NOW.getTime() + STORAGE_PREVIEW_GRANT_TTL_MS,
    );
    expect(data.assets[0]?.preview).toEqual({
      url: "https://store.private.blob.vercel-storage.com/previews/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/thumbnail.webp?signed",
      pixelWidth: 320,
      pixelHeight: 240,
    });
  });

  // The asset row is the whole lifecycle account, and it is readable without
  // storage. A workspace whose Blob store is not connected yet still gets to
  // watch an upload reach quarantine.
  it("reads no storage credential when nothing has a preview", async () => {
    const blob = vi.fn(() => {
      throw new Error("the gateway must not be built");
    });

    const data = await loadLibraryPage(
      deps([uploaded({ processingStatus: "quarantined", thumbnail: null })], {
        blob,
      }),
    );

    expect(blob).not.toHaveBeenCalled();
    expect(data.assets[0]?.preview).toBeNull();
  });

  it("shows states without images when storage refuses to sign", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const blob = (): BlobGateway => {
      throw new Error("BLOB_STORE_ID is missing");
    };

    const data = await loadLibraryPage(deps([uploaded({})], { blob }));

    expect(data.assets[0]?.processingStatus).toBe("ready");
    expect(data.assets[0]?.preview).toBeNull();
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      "[storage/previews] could not sign preview URLs for the reference library: BLOB_STORE_ID is missing",
    );
  });

  // One log line for the page rather than one per image: every grant comes from
  // the same delegation against the same store, so the first refusal is the
  // whole story.
  it("stops signing after the first refusal", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { gateway, createReadGrant } = gatewayStub();
    createReadGrant.mockRejectedValue(new Error("rate limited"));

    await loadLibraryPage(
      deps(
        [
          uploaded({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }),
          uploaded({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
        ],
        { blob: () => gateway },
      ),
    );

    expect(createReadGrant).toHaveBeenCalledOnce();
  });

  it("keeps the order the query returned", async () => {
    const data = await loadLibraryPage(
      deps([
        uploaded({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          thumbnail: null,
        }),
        uploaded({
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          thumbnail: null,
        }),
      ]),
    );

    expect(data.assets.map((asset) => asset.id)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ]);
  });
});
