import * as Config from "effect/Config";
import type * as ConfigProvider from "effect/ConfigProvider";
import type * as Redacted from "effect/Redacted";

import {
  envConfigProvider,
  processConfigProvider,
  readConfig,
} from "~/lib/env/config-source.server";
import {
  nonBlank,
  noSurroundingWhitespace,
  requiredSecret,
  requiredString,
} from "~/lib/env/config-variable.server";
import {
  retrievalEnvironmentSchema,
  vectorStoreIdSchema,
  type RetrievalEnvironment,
  type VectorStoreId,
} from "~/schemas/retrieval-projection";

const openAIApiKey = requiredSecret({
  name: "OPENAI_API_KEY",
  requirements: [
    nonBlank("must be the OpenAI project API key"),
    noSurroundingWhitespace(),
  ],
});

export interface OpenAIImageEnrichmentConfig {
  readonly apiKey: Redacted.Redacted<string>;
  /** Non-secret route choice, kept out of code while the evaluation settles it. */
  readonly model: string;
}

export interface OpenAIGenerationConfig {
  readonly apiKey: Redacted.Redacted<string>;
}

const openAIGenerationConfig: Config.Config<OpenAIGenerationConfig> =
  Config.all({ apiKey: openAIApiKey });

function readOpenAIGenerationConfig(
  provider: ConfigProvider.ConfigProvider,
): OpenAIGenerationConfig {
  return readConfig(openAIGenerationConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid OpenAI generation environment — ${issues}. See docs/secrets.md.`,
  });
}

export function parseOpenAIGenerationConfig(
  env: NodeJS.ProcessEnv,
): OpenAIGenerationConfig {
  return readOpenAIGenerationConfig(envConfigProvider(env));
}

export function getOpenAIGenerationConfig(): OpenAIGenerationConfig {
  return readOpenAIGenerationConfig(processConfigProvider());
}

export const openAIImageEnrichmentConfig: Config.Config<OpenAIImageEnrichmentConfig> =
  Config.all({
    apiKey: openAIApiKey,
    model: requiredString({
      name: "OPENAI_IMAGE_ENRICHMENT_MODEL",
      requirements: [
        nonBlank("must name the evaluated vision-capable model route"),
        noSurroundingWhitespace(),
      ],
    }),
  });

function readOpenAIImageEnrichmentConfig(
  provider: ConfigProvider.ConfigProvider,
): OpenAIImageEnrichmentConfig {
  return readConfig(openAIImageEnrichmentConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid OpenAI image-enrichment environment — ${issues}. See docs/secrets.md.`,
  });
}

export function parseOpenAIImageEnrichmentConfig(
  env: NodeJS.ProcessEnv,
): OpenAIImageEnrichmentConfig {
  return readOpenAIImageEnrichmentConfig(envConfigProvider(env));
}

export function getOpenAIImageEnrichmentConfig(): OpenAIImageEnrichmentConfig {
  return readOpenAIImageEnrichmentConfig(processConfigProvider());
}

export interface OpenAIRetrievalConfig {
  readonly apiKey: Redacted.Redacted<string>;
  /** Stable logical environment used in provider ownership metadata. */
  readonly environment: RetrievalEnvironment;
  /** Stable File Search store for this logical environment. */
  readonly vectorStoreId: VectorStoreId;
}

export const openAIRetrievalConfig: Config.Config<OpenAIRetrievalConfig> =
  Config.all({
    apiKey: openAIApiKey,
    environment: Config.map(
      requiredString({
        name: "OPENAI_RETRIEVAL_ENVIRONMENT",
        requirements: [
          nonBlank("must name the logical retrieval environment"),
          noSurroundingWhitespace(),
          {
            requirement:
              "must use lowercase letters, digits, underscores, or hyphens and start with a letter or digit",
            accepts: (value: string) =>
              retrievalEnvironmentSchema.safeParse(value).success,
          },
        ],
      }),
      (value) => retrievalEnvironmentSchema.parse(value),
    ),
    vectorStoreId: Config.map(
      requiredString({
        name: "OPENAI_RETRIEVAL_VECTOR_STORE_ID",
        requirements: [
          nonBlank("must name the stable environment vector store"),
          noSurroundingWhitespace(),
          {
            requirement: "must be an OpenAI vector store ID beginning with vs_",
            accepts: (value: string) =>
              vectorStoreIdSchema.safeParse(value).success,
          },
        ],
      }),
      (value) => vectorStoreIdSchema.parse(value),
    ),
  });

function readOpenAIRetrievalConfig(
  provider: ConfigProvider.ConfigProvider,
): OpenAIRetrievalConfig {
  return readConfig(openAIRetrievalConfig, {
    provider,
    failure: (issues: string) =>
      `Invalid OpenAI retrieval environment — ${issues}. See docs/secrets.md.`,
  });
}

export function parseOpenAIRetrievalConfig(
  env: NodeJS.ProcessEnv,
): OpenAIRetrievalConfig {
  return readOpenAIRetrievalConfig(envConfigProvider(env));
}

export function getOpenAIRetrievalConfig(): OpenAIRetrievalConfig {
  return readOpenAIRetrievalConfig(processConfigProvider());
}
