import { inArray } from "drizzle-orm";

import type { AccessAuthContext } from "~/lib/auth/auth.types";
import type { Database } from "~/lib/db/client.server";
import { assets } from "~/lib/db/schema";
import { createOpenAIRetrievalGateway } from "~/lib/openai/openai-retrieval.server";
import { getOpenAIRetrievalConfig } from "~/lib/openai/openai-env.server";
import { createRetrievalCandidateDao } from "~/lib/openai/retrieval-candidate.server";
import { createRetrievalService } from "~/lib/openai/retrieval.server";
import { retrievalSearchInputSchema } from "~/schemas/retrieval-projection";
import type {
  RetrievalCandidate,
  RetrievalSearchInput,
} from "~/schemas/retrieval-projection";

export interface GenerationLibrarySearchDependencies {
  readonly search: (input: {
    readonly query: RetrievalSearchInput;
    readonly signal: AbortSignal;
  }) => Promise<RetrievalCandidate[]>;
  readonly loadNames: (
    assetIds: readonly string[],
  ) => Promise<Array<{ readonly id: string; readonly name: string }>>;
}

export async function searchGenerationLibrary(
  db: Database,
  auth: AccessAuthContext,
  query: unknown,
  signal: AbortSignal,
): Promise<Array<RetrievalCandidate & { readonly name: string }>> {
  const config = getOpenAIRetrievalConfig();
  const service = createRetrievalService({
    config,
    gateway: createOpenAIRetrievalGateway({ config }),
    dao: createRetrievalCandidateDao(db),
  });
  return searchGenerationLibraryWithDependencies(query, signal, {
    search: ({ query: parsed, signal: requestSignal }) =>
      service.search({ auth, query: parsed, signal: requestSignal }),
    loadNames: (assetIds) =>
      db
        .select({ id: assets.id, name: assets.originalFilename })
        .from(assets)
        .where(inArray(assets.id, assetIds)),
  });
}

export async function searchGenerationLibraryWithDependencies(
  query: unknown,
  signal: AbortSignal,
  dependencies: GenerationLibrarySearchDependencies,
): Promise<Array<RetrievalCandidate & { readonly name: string }>> {
  const parsed = retrievalSearchInputSchema.parse(query);
  const candidates = await dependencies.search({ query: parsed, signal });
  if (candidates.length === 0) return [];
  const names = await dependencies.loadNames(
    candidates.map((candidate) => candidate.assetId),
  );
  const nameById = new Map(names.map((row) => [row.id, row.name]));
  return candidates.map((candidate) => ({
    ...candidate,
    name: nameById.get(candidate.assetId) ?? "Approved reference",
  }));
}
