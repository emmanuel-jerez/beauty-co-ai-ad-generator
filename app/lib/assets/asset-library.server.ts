import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import {
  assetDerivatives,
  assetImageRepresentationJobs,
  assets,
  users,
} from "~/lib/db/schema";
import { CURRENT_IMAGE_REPRESENTATION } from "~/lib/openai/image-representation-policy";
import type {
  ImageAiReadiness,
  ImageRepresentationJobStatus,
} from "~/schemas/image-representation";

import type {
  AssetLibraryDao,
  ApprovedLibraryReference,
  GovernedLibraryAsset,
  LibraryReviewCandidate,
  AssetThumbnail,
  UploadedAsset,
} from "./assets.types";

/**
 * The read side of asset ingestion: one query, no writes, no transaction.
 *
 * The join is a `LEFT JOIN` on the thumbnail kind rather than a second round
 * trip, because `uq_asset_derivatives_asset_kind` makes it at most one row per
 * asset — so the listing stays one query however many assets it returns, and an
 * asset still being processed simply has no derivative to join to.
 */
export function createAssetLibraryDao(db: Database): AssetLibraryDao {
  return {
    async listUploadedBy(input): Promise<UploadedAsset[]> {
      const rows = await db
        .select({
          id: assets.id,
          originalFilename: assets.originalFilename,
          sizeInBytes: assets.sizeInBytes,
          processingStatus: assets.processingStatus,
          processingRejectionReason: assets.processingRejectionReason,
          referenceStatus: assets.referenceStatus,
          createdAt: assets.createdAt,
          thumbnailPathname: assetDerivatives.pathname,
          thumbnailContentType: assetDerivatives.contentType,
          thumbnailPixelWidth: assetDerivatives.pixelWidth,
          thumbnailPixelHeight: assetDerivatives.pixelHeight,
        })
        .from(assets)
        .leftJoin(
          assetDerivatives,
          and(
            eq(assetDerivatives.assetId, assets.id),
            eq(assetDerivatives.kind, "thumbnail"),
          ),
        )
        .where(
          and(
            eq(assets.createdByUserId, input.uploaderUserId),
            eq(assets.purpose, "library_reference"),
            // A removed asset keeps its row so de-indexing and reconciliation
            // still have something to read (invariant 4). It is not a thing
            // anyone uploaded and is still waiting on.
            isNull(assets.deletedAt),
          ),
        )
        // The id breaks a tie so two assets created in the same instant do not
        // swap places between one poll of this page and the next.
        .orderBy(desc(assets.createdAt), desc(assets.id))
        .limit(input.limit);

      return rows.map((row) => ({
        id: row.id,
        originalFilename: row.originalFilename,
        sizeInBytes: row.sizeInBytes,
        processingStatus: row.processingStatus,
        processingRejectionReason: row.processingRejectionReason,
        referenceStatus: row.referenceStatus,
        createdAt: row.createdAt,
        thumbnail: thumbnailOf(row),
      }));
    },

    async listReviewCandidates(input): Promise<LibraryReviewCandidate[]> {
      const rows = await db
        .select({
          id: assets.id,
          originalFilename: assets.originalFilename,
          sizeInBytes: assets.sizeInBytes,
          createdAt: assets.createdAt,
          ownerDisplayName: users.displayName,
          ownerEmail: users.email,
          thumbnailPathname: assetDerivatives.pathname,
          thumbnailContentType: assetDerivatives.contentType,
          thumbnailPixelWidth: assetDerivatives.pixelWidth,
          thumbnailPixelHeight: assetDerivatives.pixelHeight,
        })
        .from(assets)
        .innerJoin(users, eq(users.id, assets.createdByUserId))
        .leftJoin(
          assetDerivatives,
          and(
            eq(assetDerivatives.assetId, assets.id),
            eq(assetDerivatives.kind, "thumbnail"),
          ),
        )
        .where(
          and(
            eq(assets.processingStatus, "ready"),
            eq(assets.purpose, "library_reference"),
            eq(assets.referenceStatus, "candidate"),
            isNull(assets.deletedAt),
          ),
        )
        .orderBy(asc(assets.createdAt), asc(assets.id))
        .limit(input.limit);

      return rows.map(governedAssetOf);
    },

    async listApprovedReferences(input): Promise<ApprovedLibraryReference[]> {
      const rows = await db
        .select({
          id: assets.id,
          originalFilename: assets.originalFilename,
          sizeInBytes: assets.sizeInBytes,
          createdAt: assets.createdAt,
          approvedAt: assets.approvedAt,
          imageRepresentationStatus: assetImageRepresentationJobs.status,
          ownerDisplayName: users.displayName,
          ownerEmail: users.email,
          thumbnailPathname: assetDerivatives.pathname,
          thumbnailContentType: assetDerivatives.contentType,
          thumbnailPixelWidth: assetDerivatives.pixelWidth,
          thumbnailPixelHeight: assetDerivatives.pixelHeight,
        })
        .from(assets)
        .innerJoin(users, eq(users.id, assets.createdByUserId))
        .leftJoin(
          assetDerivatives,
          and(
            eq(assetDerivatives.assetId, assets.id),
            eq(assetDerivatives.kind, "thumbnail"),
          ),
        )
        .leftJoin(
          assetImageRepresentationJobs,
          and(
            eq(assetImageRepresentationJobs.assetId, assets.id),
            eq(
              assetImageRepresentationJobs.sourceChecksumSha256,
              assets.checksumSha256,
            ),
            eq(
              assetImageRepresentationJobs.kind,
              CURRENT_IMAGE_REPRESENTATION.kind,
            ),
            eq(
              assetImageRepresentationJobs.representationVersion,
              CURRENT_IMAGE_REPRESENTATION.representationVersion,
            ),
          ),
        )
        .where(
          and(
            eq(assets.processingStatus, "ready"),
            eq(assets.purpose, "library_reference"),
            eq(assets.referenceStatus, "approved"),
            isNotNull(assets.approvedAt),
            isNull(assets.deletedAt),
          ),
        )
        .orderBy(desc(assets.approvedAt), desc(assets.id))
        .limit(input.limit);

      return rows.map((row): ApprovedLibraryReference => ({
        ...governedAssetOf(row),
        approvedAt: requiredApprovalDate(row.approvedAt, row.id),
        aiReadiness: imageAiReadinessOf(row.imageRepresentationStatus),
      }));
    },
  };
}

function imageAiReadinessOf(
  status: ImageRepresentationJobStatus | null,
): ImageAiReadiness {
  if (status === "ready" || status === "failed") return status;
  return "pending";
}

interface JoinedThumbnailColumns {
  readonly thumbnailPathname: AssetThumbnail["pathname"] | null;
  readonly thumbnailContentType: AssetThumbnail["contentType"] | null;
  readonly thumbnailPixelWidth: number | null;
  readonly thumbnailPixelHeight: number | null;
}

interface JoinedGovernedAssetColumns extends JoinedThumbnailColumns {
  readonly id: string;
  readonly originalFilename: string;
  readonly sizeInBytes: number | null;
  readonly createdAt: Date;
  readonly ownerDisplayName: string | null;
  readonly ownerEmail: string;
}

function governedAssetOf(
  row: JoinedGovernedAssetColumns,
): GovernedLibraryAsset {
  return {
    id: row.id,
    originalFilename: row.originalFilename,
    sizeInBytes: row.sizeInBytes,
    createdAt: row.createdAt,
    owner: {
      displayName: row.ownerDisplayName,
      email: row.ownerEmail,
    },
    thumbnail: thumbnailOf(row),
  };
}

function requiredApprovalDate(value: Date | null, assetId: string): Date {
  if (value === null) {
    throw new Error(
      `Approved Library asset ${assetId} has no approval timestamp.`,
    );
  }
  return value;
}

/**
 * The joined columns as a thumbnail, or nothing.
 *
 * Every column is checked rather than only the pathname: the derivative table
 * declares all four `NOT NULL`, so they are null together exactly when the
 * outer join found no row, and reading one to decide about the others would be
 * trusting that agreement instead of proving it.
 */
function thumbnailOf(row: JoinedThumbnailColumns): AssetThumbnail | null {
  if (
    row.thumbnailPathname === null ||
    row.thumbnailContentType === null ||
    row.thumbnailPixelWidth === null ||
    row.thumbnailPixelHeight === null
  ) {
    return null;
  }
  return {
    pathname: row.thumbnailPathname,
    contentType: row.thumbnailContentType,
    pixelWidth: row.thumbnailPixelWidth,
    pixelHeight: row.thumbnailPixelHeight,
  };
}
