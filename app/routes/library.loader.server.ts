import type {
  AssetPreview,
  IngestedAsset,
} from "~/components/AssetIngestionList/AssetIngestionList.types";
import type { ApprovedReferenceView } from "~/components/ApprovedReferenceList/ApprovedReferenceList.types";
import type { LibraryReviewCandidateView } from "~/components/LibraryReviewQueue/LibraryReviewQueue.types";
import type {
  ApprovedLibraryReference,
  AssetLibraryDao,
  AssetThumbnail,
  LibraryReviewCandidate,
  UploadedAsset,
} from "~/lib/assets/assets.types";
import { canReviewLibrary } from "~/lib/assets/library-permissions";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { logFailure } from "~/lib/observability/failure-log.server";
import { createBlobGateway } from "~/lib/storage/blob.server";
import { getBlobOidcCredentials } from "~/lib/storage/storage-env.server";
import { STORAGE_PREVIEW_GRANT_TTL_MS } from "~/lib/storage/storage-policy";
import type { StoragePolicy } from "~/lib/storage/storage-policy";
import type { BlobGateway } from "~/lib/storage/storage.types";

import type { LibraryLoaderData } from "./library.types";

/**
 * How many of a person's uploads the page shows.
 *
 * A ceiling rather than pagination, because the thing this page is for is
 * watching recent uploads move through §10's lifecycle, and every asset on it
 * may cost a signed URL. The governed lists have their own ceilings below;
 * cursor pagination remains a later read-side refinement once those sets grow
 * beyond an internal reviewer's working window.
 */
export const INGESTION_PAGE_SIZE = 48;
export const LIBRARY_PAGE_SIZE = 48;
export const REVIEW_QUEUE_PAGE_SIZE = 48;

export interface LibraryPageDeps {
  readonly auth: AccessAuthContext;
  readonly dao: AssetLibraryDao;
  readonly policy: StoragePolicy;
  /**
   * The storage boundary, built on first use.
   *
   * A thunk rather than a gateway because the Blob credentials are read from
   * the request environment and a page with nothing to preview has no reason to
   * need them: a workspace whose store is not connected yet still gets to watch
   * its uploads reach quarantine.
   */
  readonly blob: () => BlobGateway;
  readonly now: Date;
}

export async function loadLibraryPage(
  deps: LibraryPageDeps,
): Promise<LibraryLoaderData> {
  const canReview: boolean = canReviewLibrary(deps.auth.scopes);
  const [uploaded, approved, candidates]: [
    UploadedAsset[],
    ApprovedLibraryReference[],
    LibraryReviewCandidate[],
  ] = await Promise.all([
    deps.dao.listUploadedBy({
      uploaderUserId: deps.auth.userId,
      limit: INGESTION_PAGE_SIZE,
    }),
    deps.dao.listApprovedReferences({ limit: LIBRARY_PAGE_SIZE }),
    canReview
      ? deps.dao.listReviewCandidates({ limit: REVIEW_QUEUE_PAGE_SIZE })
      : Promise.resolve([]),
  ]);
  const previewUrls: Map<string, string> = await signPreviews(
    deps,
    uniquePreviewableAssets([...uploaded, ...approved, ...candidates]),
  );

  return {
    assets: uploaded.map((asset: UploadedAsset): IngestedAsset => ({
      id: asset.id,
      filename: asset.originalFilename,
      uploadedAt: asset.createdAt.toISOString(),
      sizeInBytes: asset.sizeInBytes,
      processingStatus: asset.processingStatus,
      rejectionReason: asset.processingRejectionReason,
      referenceStatus: asset.referenceStatus,
      preview: previewOf(asset, previewUrls.get(asset.id)),
    })),
    approvedReferences: approved.map(
      (reference: ApprovedLibraryReference): ApprovedReferenceView => ({
        id: reference.id,
        filename: reference.originalFilename,
        approvedAt: reference.approvedAt.toISOString(),
        aiReadiness: reference.aiReadiness,
        sizeInBytes: reference.sizeInBytes,
        owner: reference.owner,
        preview: previewOf(reference, previewUrls.get(reference.id)),
      }),
    ),
    review: {
      canReview,
      candidates: candidates.map(
        (candidate: LibraryReviewCandidate): LibraryReviewCandidateView => ({
          id: candidate.id,
          filename: candidate.originalFilename,
          uploadedAt: candidate.createdAt.toISOString(),
          sizeInBytes: candidate.sizeInBytes,
          owner: candidate.owner,
          preview: previewOf(candidate, previewUrls.get(candidate.id)),
        }),
      ),
    },
    upload: {
      allowedContentTypes: deps.policy.allowedContentTypes,
      maximumSizeInBytes: deps.policy.maximumUploadSizeInBytes,
    },
  };
}

/**
 * The gateway this request will use, built at most once.
 *
 * Lives here rather than in the route module so the route stays a shell, and
 * memoized because the gateway holds the store-wide read delegation that a page
 * of thumbnails amortizes: a fresh gateway per preview would mean a
 * control-plane call per image.
 */
export function requestBlobGateway(): () => BlobGateway {
  let gateway: BlobGateway | undefined;
  return () => (gateway ??= createBlobGateway(getBlobOidcCredentials()));
}

/**
 * A short-lived URL per asset that has a thumbnail.
 *
 * One `try` around the whole loop on purpose. Every grant here is signed from
 * the same delegation against the same store, so the first refusal is the whole
 * story and repeating it once per image would only fill the log. A page that
 * cannot sign its previews still reports every asset's state, which is what
 * §10 asks the UI to expose; it just shows placeholders where the images were.
 */
async function signPreviews(
  deps: LibraryPageDeps,
  assetsWithPreviews: readonly PreviewableAsset[],
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const previewable: PreviewableAsset[] = assetsWithPreviews.filter(
    (asset: PreviewableAsset) => asset.thumbnail !== null,
  );
  if (previewable.length === 0) return urls;

  const validUntil: number = deps.now.getTime() + STORAGE_PREVIEW_GRANT_TTL_MS;
  try {
    const blob: BlobGateway = deps.blob();
    for (const asset of previewable) {
      if (asset.thumbnail === null) continue;
      const grant = await blob.createReadGrant(
        asset.thumbnail.pathname,
        validUntil,
      );
      urls.set(asset.id, grant.url);
    }
  } catch (error: unknown) {
    logFailure({
      scope: "storage/previews",
      summary: "could not sign preview URLs for the reference library",
      error,
    });
  }
  return urls;
}

interface PreviewableAsset {
  readonly id: string;
  readonly thumbnail: AssetThumbnail | null;
}

function uniquePreviewableAssets(
  assetsWithPreviews: readonly PreviewableAsset[],
): PreviewableAsset[] {
  const unique = new Map<string, PreviewableAsset>();
  for (const asset of assetsWithPreviews) unique.set(asset.id, asset);
  return [...unique.values()];
}

function previewOf(
  asset: PreviewableAsset,
  url: string | undefined,
): AssetPreview | null {
  if (asset.thumbnail === null || url === undefined) return null;

  return {
    url,
    pixelWidth: asset.thumbnail.pixelWidth,
    pixelHeight: asset.thumbnail.pixelHeight,
  };
}
