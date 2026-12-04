import { inspect } from "node:util";

import * as Redacted from "effect/Redacted";
import { describe, expect, it } from "vitest";

import {
  parseOpenAIGenerationConfig,
  parseOpenAIImageEnrichmentConfig,
  parseOpenAIRetrievalConfig,
} from "./openai-env.server";

const API_KEY = "sk-proj-example-value-never-log";

describe("OpenAI generation configuration", () => {
  it("needs only the project key because every model and parameter is governed data", () => {
    const config = parseOpenAIGenerationConfig({ OPENAI_API_KEY: API_KEY });

    expect(Redacted.value(config.apiKey)).toBe(API_KEY);
    expect(inspect(config, { depth: 5 })).not.toContain(API_KEY);
  });

  it("fails closed without echoing rejected key material", () => {
    expect(() =>
      parseOpenAIGenerationConfig({ OPENAI_API_KEY: `${API_KEY}\n` }),
    ).toThrowError(
      expect.objectContaining({
        message: expect.not.stringContaining(API_KEY),
      }),
    );
  });
});

describe("OpenAI image-enrichment configuration", () => {
  it("keeps the credential redacted and the evaluated model route readable", () => {
    const config = parseOpenAIImageEnrichmentConfig({
      OPENAI_API_KEY: API_KEY,
      OPENAI_IMAGE_ENRICHMENT_MODEL: "gpt-evaluated-vision-model",
    });

    expect(Redacted.value(config.apiKey)).toBe(API_KEY);
    expect(config.model).toBe("gpt-evaluated-vision-model");
    expect(inspect(config, { depth: 5 })).not.toContain(API_KEY);
  });

  it.each(["OPENAI_API_KEY", "OPENAI_IMAGE_ENRICHMENT_MODEL"])(
    "names %s when it is absent",
    (name: string) => {
      const env: NodeJS.ProcessEnv = {
        OPENAI_API_KEY: API_KEY,
        OPENAI_IMAGE_ENRICHMENT_MODEL: "gpt-evaluated-vision-model",
      };
      delete env[name];
      expect(() => parseOpenAIImageEnrichmentConfig(env)).toThrow(
        new RegExp(name, "u"),
      );
    },
  );

  it("never includes rejected key material in a diagnostic", () => {
    expect(() =>
      parseOpenAIImageEnrichmentConfig({
        OPENAI_API_KEY: `${API_KEY}\n`,
        OPENAI_IMAGE_ENRICHMENT_MODEL: "gpt-evaluated-vision-model",
      }),
    ).toThrowError(
      expect.objectContaining({
        message: expect.not.stringContaining(API_KEY),
      }),
    );
  });
});

describe("OpenAI retrieval configuration", () => {
  const env: NodeJS.ProcessEnv = {
    OPENAI_API_KEY: API_KEY,
    OPENAI_RETRIEVAL_ENVIRONMENT: "preview_mr_63",
    OPENAI_RETRIEVAL_VECTOR_STORE_ID: "vs_preview_example",
  };

  it("keeps the API key redacted while exposing only provider coordinates", () => {
    const config = parseOpenAIRetrievalConfig(env);

    expect(Redacted.value(config.apiKey)).toBe(API_KEY);
    expect(config).toMatchObject({
      environment: "preview_mr_63",
      vectorStoreId: "vs_preview_example",
    });
    expect(inspect(config, { depth: 5 })).not.toContain(API_KEY);
  });

  it.each([
    "OPENAI_API_KEY",
    "OPENAI_RETRIEVAL_ENVIRONMENT",
    "OPENAI_RETRIEVAL_VECTOR_STORE_ID",
  ])("names %s when it is absent", (name: string) => {
    const incomplete = { ...env };
    delete incomplete[name];

    expect(() => parseOpenAIRetrievalConfig(incomplete)).toThrow(
      new RegExp(name, "u"),
    );
  });

  it.each([
    ["OPENAI_RETRIEVAL_ENVIRONMENT", "Preview MR 63"],
    ["OPENAI_RETRIEVAL_VECTOR_STORE_ID", "file_not_a_store"],
  ])("rejects an invalid %s without echoing it", (name, value) => {
    const invalid = { ...env, [name]: value };

    expect(() => parseOpenAIRetrievalConfig(invalid)).toThrowError(
      expect.objectContaining({ message: expect.not.stringContaining(value) }),
    );
  });
});
