import { z } from "zod";

import { hasAnyAccessScope } from "~/lib/auth/access-scopes";
import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { APP_ACCESS_SCOPES } from "~/schemas/access";
import { sha256ChecksumSchema } from "~/schemas/asset";
import { imageRepresentationIdSchema } from "~/schemas/image-representation";
import {
  exactReferenceLookupSchema,
  retrievalSearchInputSchema,
  type RetrievalCandidate,
  type RetrievalEnvironment,
  type RetrievalSearchInput,
  type VectorStoreId,
} from "~/schemas/retrieval-projection";

import type { OpenAIRetrievalConfig } from "./openai-env.server";
import type {
  OpenAIRetrievalGateway,
  ProviderSearchMatch,
} from "./openai-retrieval.types";
import { RetrievalAuthorizationError } from "./retrieval-projection-errors.server";
import { RETRIEVAL_ATTRIBUTE_KEYS } from "./retrieval-projection-policy";

export interface RetrievalCandidateHint {
  readonly providerFileId: string;
  readonly assetId: string;
  readonly representationId: z.infer<typeof imageRepresentationIdSchema>;
  readonly sourceChecksumSha256: z.infer<typeof sha256ChecksumSchema>;
  readonly representationVersion: string;
  readonly score: number;
}

export interface RetrievalCandidateCoordinates {
  readonly environment: RetrievalEnvironment;
  readonly vectorStoreId: VectorStoreId;
}

export interface RetrievalCandidateDao {
  reauthorizeSemanticCandidates(
    input: RetrievalCandidateCoordinates & {
      readonly hints: readonly RetrievalCandidateHint[];
    },
  ): Promise<RetrievalCandidate[]>;
  lookupExactCandidate(input: {
    readonly assetId: string;
  }): Promise<RetrievalCandidate | undefined>;
}

export interface RetrievalService {
  search(input: {
    readonly auth: AccessAuthContext;
    readonly query: RetrievalSearchInput;
    readonly signal: AbortSignal;
  }): Promise<RetrievalCandidate[]>;
  lookupExact(input: {
    readonly auth: AccessAuthContext;
    readonly assetId: string;
  }): Promise<RetrievalCandidate | undefined>;
}

/**
 * Provider results are discovery hints, never authorization decisions.
 *
 * Search attributes are parsed and then joined back to current app-owned rows.
 * Provider excerpts are deliberately absent from this boundary: retrieved text
 * is untrusted content and later generation code must not confuse it with
 * instructions.
 */
export function createRetrievalService(input: {
  readonly config: OpenAIRetrievalConfig;
  readonly gateway: OpenAIRetrievalGateway;
  readonly dao: RetrievalCandidateDao;
}): RetrievalService {
  return {
    async search(request) {
      assertRetrievalAuthorized(request.auth);
      const query = retrievalSearchInputSchema.parse(request.query);
      const matches = await input.gateway.search({
        environment: input.config.environment,
        vectorStoreId: input.config.vectorStoreId,
        query: query.query,
        maxResults: query.maxResults,
        signal: request.signal,
      });
      return input.dao.reauthorizeSemanticCandidates({
        environment: input.config.environment,
        vectorStoreId: input.config.vectorStoreId,
        hints: candidateHints(matches, input.config.environment),
      });
    },

    async lookupExact(request) {
      assertRetrievalAuthorized(request.auth);
      const parsed = exactReferenceLookupSchema.parse({
        assetId: request.assetId,
      });
      return input.dao.lookupExactCandidate({
        assetId: parsed.assetId,
      });
    },
  };
}

function assertRetrievalAuthorized(auth: AccessAuthContext): void {
  if (hasAnyAccessScope(auth.scopes, APP_ACCESS_SCOPES)) return;
  throw new RetrievalAuthorizationError({
    message: "This account is not authorized to retrieve Library references.",
  });
}

function candidateHints(
  matches: readonly ProviderSearchMatch[],
  environment: RetrievalEnvironment,
): RetrievalCandidateHint[] {
  const candidates: RetrievalCandidateHint[] = [];
  for (const match of matches) {
    const attributes = match.attributes;
    if (
      attributes[RETRIEVAL_ATTRIBUTE_KEYS.environment] !== environment ||
      attributes[RETRIEVAL_ATTRIBUTE_KEYS.purpose] !== "library_reference" ||
      attributes[RETRIEVAL_ATTRIBUTE_KEYS.approvalState] !== "approved"
    ) {
      continue;
    }
    const parsed = z
      .object({
        assetId: z.uuid(),
        representationId: imageRepresentationIdSchema,
        sourceChecksumSha256: sha256ChecksumSchema,
        representationVersion: z.string().trim().min(1),
      })
      .safeParse({
        assetId: attributes[RETRIEVAL_ATTRIBUTE_KEYS.assetId],
        representationId: attributes[RETRIEVAL_ATTRIBUTE_KEYS.representationId],
        sourceChecksumSha256:
          attributes[RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum],
        representationVersion:
          attributes[RETRIEVAL_ATTRIBUTE_KEYS.representationVersion],
      });
    if (!parsed.success) continue;
    candidates.push({
      providerFileId: match.fileId,
      ...parsed.data,
      score: match.score,
    });
  }
  return candidates;
}
