import * as Redacted from "effect/Redacted";
import { describe, expect, it, vi } from "vitest";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import { sha256ChecksumSchema } from "~/schemas/asset";
import { imageRepresentationIdSchema } from "~/schemas/image-representation";
import {
  retrievalEnvironmentSchema,
  vectorStoreIdSchema,
  type RetrievalCandidate,
} from "~/schemas/retrieval-projection";

import type { OpenAIRetrievalConfig } from "./openai-env.server";
import type { OpenAIRetrievalGateway } from "./openai-retrieval.types";
import { RetrievalAuthorizationError } from "./retrieval-projection-errors.server";
import { RETRIEVAL_ATTRIBUTE_KEYS } from "./retrieval-projection-policy";
import {
  createRetrievalService,
  type RetrievalCandidateDao,
} from "./retrieval.server";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const REPRESENTATION_ID = imageRepresentationIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const CHECKSUM = sha256ChecksumSchema.parse("a".repeat(64));
const ENVIRONMENT = retrievalEnvironmentSchema.parse("test");
const VECTOR_STORE_ID = vectorStoreIdSchema.parse("vs_test_store");
const CONFIG: OpenAIRetrievalConfig = {
  apiKey: Redacted.make("sk-unit-test"),
  environment: ENVIRONMENT,
  vectorStoreId: VECTOR_STORE_ID,
};
const AUTH: AccessAuthContext = {
  userId: "33333333-3333-4333-8333-333333333333",
  clerkUserId: "user_test",
  clerkSessionId: "sess_test",
  email: "creator@example.test",
  displayName: "Creator",
  scopes: ["creator"],
};
const CANDIDATE: RetrievalCandidate = {
  assetId: ASSET_ID,
  representationId: REPRESENTATION_ID,
  sourceChecksumSha256: CHECKSUM,
  score: 0.8,
};

function gateway(): OpenAIRetrievalGateway {
  return {
    listFiles: vi.fn(),
    listVectorStoreFiles: vi.fn(),
    createFile: vi.fn(),
    attachFile: vi.fn(),
    retrieveVectorStoreFile: vi.fn(),
    detachFile: vi.fn(),
    deleteFile: vi.fn(),
    search: vi.fn(async () => []),
  };
}

function dao(): RetrievalCandidateDao {
  return {
    reauthorizeSemanticCandidates: vi.fn(async () => []),
    lookupExactCandidate: vi.fn(async () => undefined),
  };
}

describe("application-controlled retrieval", () => {
  it("fails closed before contacting OpenAI when the verified context has no scope", async () => {
    const provider = gateway();
    const candidates = dao();
    const service = createRetrievalService({
      config: CONFIG,
      gateway: provider,
      dao: candidates,
    });

    await expect(
      service.search({
        auth: { ...AUTH, scopes: [] },
        query: { query: "hydration", maxResults: 5 },
        signal: new AbortController().signal,
      }),
    ).rejects.toBeInstanceOf(RetrievalAuthorizationError);
    expect(provider.search).not.toHaveBeenCalled();
    expect(candidates.reauthorizeSemanticCandidates).not.toHaveBeenCalled();
  });

  it("discards malformed and cross-environment hints before database reauthorization", async () => {
    const provider = gateway();
    vi.mocked(provider.search).mockResolvedValue([
      {
        fileId: "file_valid",
        filename: "valid.md",
        score: 0.8,
        attributes: {
          [RETRIEVAL_ATTRIBUTE_KEYS.environment]: ENVIRONMENT,
          [RETRIEVAL_ATTRIBUTE_KEYS.purpose]: "library_reference",
          [RETRIEVAL_ATTRIBUTE_KEYS.approvalState]: "approved",
          [RETRIEVAL_ATTRIBUTE_KEYS.assetId]: ASSET_ID,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationId]: REPRESENTATION_ID,
          [RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum]: CHECKSUM,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationVersion]: "visual-profile-v1",
        },
      },
      {
        fileId: "file_cross_environment",
        filename: "other.md",
        score: 0.99,
        attributes: {
          [RETRIEVAL_ATTRIBUTE_KEYS.environment]: "production",
          [RETRIEVAL_ATTRIBUTE_KEYS.purpose]: "library_reference",
          [RETRIEVAL_ATTRIBUTE_KEYS.approvalState]: "approved",
          [RETRIEVAL_ATTRIBUTE_KEYS.assetId]: ASSET_ID,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationId]: REPRESENTATION_ID,
          [RETRIEVAL_ATTRIBUTE_KEYS.sourceChecksum]: CHECKSUM,
          [RETRIEVAL_ATTRIBUTE_KEYS.representationVersion]: "visual-profile-v1",
        },
      },
      {
        fileId: "file_malformed",
        filename: "bad.md",
        score: 0.95,
        attributes: {
          [RETRIEVAL_ATTRIBUTE_KEYS.environment]: ENVIRONMENT,
          [RETRIEVAL_ATTRIBUTE_KEYS.purpose]: "library_reference",
          [RETRIEVAL_ATTRIBUTE_KEYS.approvalState]: "approved",
          [RETRIEVAL_ATTRIBUTE_KEYS.assetId]: "not-a-uuid",
        },
      },
    ]);
    const candidates = dao();
    vi.mocked(candidates.reauthorizeSemanticCandidates).mockResolvedValue([
      CANDIDATE,
    ]);
    const service = createRetrievalService({
      config: CONFIG,
      gateway: provider,
      dao: candidates,
    });

    await expect(
      service.search({
        auth: AUTH,
        query: { query: "hydration", maxResults: 5 },
        signal: new AbortController().signal,
      }),
    ).resolves.toEqual([CANDIDATE]);
    expect(candidates.reauthorizeSemanticCandidates).toHaveBeenCalledWith({
      environment: ENVIRONMENT,
      vectorStoreId: VECTOR_STORE_ID,
      hints: [
        {
          providerFileId: "file_valid",
          assetId: ASSET_ID,
          representationId: REPRESENTATION_ID,
          sourceChecksumSha256: CHECKSUM,
          representationVersion: "visual-profile-v1",
          score: 0.8,
        },
      ],
    });
  });

  it("uses the database for an exact selected reference without semantic ranking", async () => {
    const provider = gateway();
    const candidates = dao();
    vi.mocked(candidates.lookupExactCandidate).mockResolvedValue({
      ...CANDIDATE,
      score: null,
    });
    const service = createRetrievalService({
      config: CONFIG,
      gateway: provider,
      dao: candidates,
    });

    await expect(
      service.lookupExact({ auth: AUTH, assetId: ASSET_ID }),
    ).resolves.toEqual({ ...CANDIDATE, score: null });
    expect(provider.search).not.toHaveBeenCalled();
    expect(candidates.lookupExactCandidate).toHaveBeenCalledWith({
      assetId: ASSET_ID,
    });
  });
});
