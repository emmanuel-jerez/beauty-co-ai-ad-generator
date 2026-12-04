import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import type { Database } from "~/lib/db/client.server";
import {
  assetImageRepresentations,
  assetRetrievalProjections,
  assets,
} from "~/lib/db/schema";
import {
  retrievalCandidateSchema,
  type RetrievalCandidate,
} from "~/schemas/retrieval-projection";

import { CURRENT_IMAGE_REPRESENTATION } from "./image-representation-policy";
import type {
  RetrievalCandidateCoordinates,
  RetrievalCandidateDao,
} from "./retrieval.server";

/** Database truth gate applied after provider discovery and for exact lookup. */
export function createRetrievalCandidateDao(
  db: Database,
): RetrievalCandidateDao {
  return {
    async reauthorizeSemanticCandidates(input) {
      if (input.hints.length === 0) return [];
      const providerFileIds = [
        ...new Set(input.hints.map((hint) => hint.providerFileId)),
      ];
      const rows = await db
        .select({
          assetId: assets.id,
          representationId: assetImageRepresentations.id,
          sourceChecksumSha256: assetImageRepresentations.sourceChecksumSha256,
          representationVersion:
            assetImageRepresentations.representationVersion,
          providerFileId: assetRetrievalProjections.providerFileId,
        })
        .from(assetRetrievalProjections)
        .innerJoin(
          assetImageRepresentations,
          eq(
            assetImageRepresentations.id,
            assetRetrievalProjections.representationId,
          ),
        )
        .innerJoin(assets, eq(assets.id, assetImageRepresentations.assetId))
        .where(
          and(
            eligibleReadyProjection(input),
            inArray(assetRetrievalProjections.providerFileId, providerFileIds),
          ),
        );
      const authorizedByFileId = new Map(
        rows.flatMap((row) =>
          row.providerFileId === null
            ? []
            : [[row.providerFileId, row] as const],
        ),
      );
      const seen = new Set<string>();
      const candidates: RetrievalCandidate[] = [];
      for (const hint of input.hints) {
        if (seen.has(hint.providerFileId)) continue;
        const row = authorizedByFileId.get(hint.providerFileId);
        if (
          row === undefined ||
          row.assetId !== hint.assetId ||
          row.representationId !== hint.representationId ||
          row.sourceChecksumSha256 !== hint.sourceChecksumSha256 ||
          row.representationVersion !== hint.representationVersion
        ) {
          continue;
        }
        seen.add(hint.providerFileId);
        candidates.push(
          retrievalCandidateSchema.parse({
            assetId: row.assetId,
            representationId: row.representationId,
            sourceChecksumSha256: row.sourceChecksumSha256,
            score: hint.score,
          }),
        );
      }
      return candidates;
    },

    async lookupExactCandidate(input) {
      const rows = await db
        .select({
          assetId: assets.id,
          representationId: assetImageRepresentations.id,
          sourceChecksumSha256: assetImageRepresentations.sourceChecksumSha256,
        })
        .from(assetImageRepresentations)
        .innerJoin(assets, eq(assets.id, assetImageRepresentations.assetId))
        .where(
          and(eligibleCurrentRepresentation(), eq(assets.id, input.assetId)),
        )
        .limit(1);
      const row = rows[0];
      return row === undefined
        ? undefined
        : retrievalCandidateSchema.parse({ ...row, score: null });
    },
  };
}

function eligibleReadyProjection(
  input: RetrievalCandidateCoordinates,
): ReturnType<typeof and> {
  return and(
    eq(assetRetrievalProjections.environment, input.environment),
    eq(assetRetrievalProjections.vectorStoreId, input.vectorStoreId),
    eq(assetRetrievalProjections.desiredState, "present"),
    eq(assetRetrievalProjections.status, "ready"),
    isNotNull(assetRetrievalProjections.providerFileId),
    eq(assetRetrievalProjections.providerIngestionStatus, "completed"),
    eligibleCurrentRepresentation(),
  );
}

function eligibleCurrentRepresentation(): ReturnType<typeof and> {
  return and(
    eq(assets.processingStatus, "ready"),
    eq(assets.referenceStatus, "approved"),
    eq(assets.retentionClass, "permanent"),
    isNull(assets.deletedAt),
    isNull(assets.supersededByAssetId),
    isNotNull(assets.checksumSha256),
    eq(assetImageRepresentations.sourceChecksumSha256, assets.checksumSha256),
    eq(assetImageRepresentations.kind, CURRENT_IMAGE_REPRESENTATION.kind),
    eq(
      assetImageRepresentations.representationVersion,
      CURRENT_IMAGE_REPRESENTATION.representationVersion,
    ),
  );
}
