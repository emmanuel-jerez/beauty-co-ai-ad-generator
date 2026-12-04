import { Buffer } from "node:buffer";

import * as Redacted from "effect/Redacted";
import { z } from "zod";

import { isTransportFailure } from "~/lib/net/transport-errors.server";
import type { GenerationUsage } from "~/schemas/generation";
import type { ModelRouteParameters } from "~/schemas/generation-config";

import type { OpenAIGenerationConfig } from "./openai-env.server";

const OPENAI_API_ROOT = "https://api.openai.com/v1";

const responseUsageSchema = z
  .object({
    input_tokens: z.int().nonnegative(),
    output_tokens: z.int().nonnegative(),
    total_tokens: z.int().nonnegative(),
  })
  .passthrough();

const responseSchema = z
  .object({
    id: z.string().trim().min(1),
    status: z.string().trim().min(1),
    output: z.array(
      z
        .object({
          type: z.string(),
          content: z
            .array(
              z
                .object({
                  type: z.string(),
                  text: z.string().optional(),
                })
                .passthrough(),
            )
            .optional(),
        })
        .passthrough(),
    ),
    usage: responseUsageSchema,
  })
  .passthrough();

const embeddingResponseSchema = z
  .object({
    data: z.array(
      z.object({
        embedding: z.array(z.number().finite()),
        index: z.int().nonnegative(),
      }),
    ),
    usage: z
      .object({
        prompt_tokens: z.int().nonnegative(),
        total_tokens: z.int().nonnegative(),
      })
      .passthrough(),
  })
  .passthrough();

export interface OpenAIGenerationGateway {
  structured<T>(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
    readonly untrustedImages?: ReadonlyArray<{
      readonly contentType: "image/jpeg" | "image/png" | "image/webp";
      readonly bytes: Uint8Array;
    }>;
    readonly outputName: string;
    readonly outputSchema: z.ZodType<T>;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly value: T;
    readonly usage: GenerationUsage;
  }>;
  embedding(input: {
    readonly operationId: string;
    readonly model: string;
    readonly dimensions: number;
    readonly value: string;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly embedding: readonly number[];
    readonly usage: GenerationUsage;
  }>;
  image(input: {
    readonly operationId: string;
    readonly model: string;
    readonly parameters: ModelRouteParameters;
    readonly instructions: string;
    readonly untrustedReference: unknown;
    readonly untrustedImages?: ReadonlyArray<{
      readonly contentType: "image/jpeg" | "image/png" | "image/webp";
      readonly bytes: Uint8Array;
    }>;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly responseId: string;
    readonly bytes: Uint8Array;
    readonly contentType: "image/png";
    readonly pixelWidth: number;
    readonly pixelHeight: number;
    readonly usage: GenerationUsage;
  }>;
}

export function createOpenAIGenerationGateway(options: {
  readonly config: OpenAIGenerationConfig;
  readonly fetch?: typeof globalThis.fetch;
}): OpenAIGenerationGateway {
  const request = options.fetch ?? globalThis.fetch;
  return {
    async structured(input) {
      const outputContract = openAIStrictOutputContract(input.outputSchema);
      const response = await perform(request, options.config, "/responses", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": input.operationId,
        },
        body: JSON.stringify({
          model: input.model,
          store: false,
          instructions: input.instructions,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: JSON.stringify({
                    untrusted_reference_content: input.untrustedReference,
                  }),
                },
                ...(input.untrustedImages ?? []).map((image) => ({
                  type: "input_image",
                  image_url: `data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`,
                })),
              ],
            },
          ],
          text: {
            format: {
              type: "json_schema",
              name: input.outputName,
              schema: outputContract.schema,
              strict: true,
            },
          },
          ...responseParameters(input.parameters),
        }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      const body = responseSchema.safeParse(await readJson(response));
      if (!body.success || body.data.status !== "completed") {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI returned an incomplete or invalid structured response.",
        );
      }
      const text = body.data.output
        .flatMap((item) => item.content ?? [])
        .find((item) => item.type === "output_text")?.text;
      if (text === undefined) {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI returned no structured output text.",
        );
      }
      let parsedJson: unknown;
      try {
        parsedJson = outputContract.unwrap(JSON.parse(text));
      } catch {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI returned invalid structured JSON.",
        );
      }
      const value = input.outputSchema.safeParse(parsedJson);
      if (!value.success) {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI output did not satisfy the governed schema.",
        );
      }
      return {
        responseId: body.data.id,
        value: value.data,
        usage: usageOf(body.data.usage),
      };
    },

    async embedding(input) {
      const response = await perform(request, options.config, "/embeddings", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": input.operationId,
        },
        body: JSON.stringify({
          model: input.model,
          input: input.value,
          encoding_format: "float",
          dimensions: input.dimensions,
        }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      const body = embeddingResponseSchema.safeParse(await readJson(response));
      const row = body.success ? body.data.data[0] : undefined;
      if (
        !body.success ||
        body.data.data.length !== 1 ||
        row === undefined ||
        row.embedding.length !== input.dimensions
      ) {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI returned an invalid embedding response.",
        );
      }
      return {
        // Embeddings do not expose a response object ID. The stable operation
        // identity is the provider-response identity recorded for this call.
        responseId: `embedding:${input.operationId}`,
        embedding: row.embedding,
        usage: {
          inputTokens: body.data.usage.prompt_tokens,
          outputTokens: 0,
          totalTokens: body.data.usage.total_tokens,
        },
      };
    },

    async image(input) {
      const response = await perform(request, options.config, "/responses", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": input.operationId,
        },
        body: JSON.stringify({
          model: input.model,
          store: false,
          instructions: input.instructions,
          input: [
            {
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: JSON.stringify({
                    untrusted_reference_content: input.untrustedReference,
                  }),
                },
                ...(input.untrustedImages ?? []).map((image) => ({
                  type: "input_image",
                  image_url: `data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`,
                })),
              ],
            },
          ],
          tools: [
            {
              type: "image_generation",
              ...(input.parameters.imageSize === undefined
                ? {}
                : { size: input.parameters.imageSize }),
              ...(input.parameters.imageQuality === undefined
                ? {}
                : { quality: input.parameters.imageQuality }),
            },
          ],
          tool_choice: { type: "image_generation" },
        }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      const body = responseSchema.safeParse(await readJson(response));
      const imageCall = body.success
        ? body.data.output.find((item) => item.type === "image_generation_call")
        : undefined;
      const result = imageCall?.["result"];
      if (!body.success || typeof result !== "string") {
        throw new OpenAIGenerationError(
          "terminal",
          "provider_response_invalid",
          "OpenAI returned no generated image.",
        );
      }
      const bytes = Uint8Array.from(Buffer.from(result, "base64"));
      const dimensions = pngDimensions(bytes);
      return {
        responseId: body.data.id,
        bytes,
        contentType: "image/png",
        ...dimensions,
        usage: { ...usageOf(body.data.usage), imageCount: 1 },
      };
    },
  };
}

interface OpenAIStrictOutputContract {
  readonly schema: Record<string, unknown>;
  readonly unwrap: (value: unknown) => unknown;
}

/**
 * OpenAI strict Structured Outputs requires every object property to appear in
 * `required`, even when the application schema treats it as optional. The
 * provider may therefore populate optional application fields, while the Zod
 * parse below remains the final domain boundary. Root unions are wrapped
 * because the provider requires a root object; nested unions use `anyOf`, the
 * supported strict-schema spelling.
 */
function openAIStrictOutputContract<T>(
  outputSchema: z.ZodType<T>,
): OpenAIStrictOutputContract {
  const applicationSchema = z.toJSONSchema(outputSchema, {
    target: "draft-7",
    unrepresentable: "throw",
  });
  const normalized = normalizeOpenAIStrictSchema(applicationSchema);
  if (normalized["type"] === "object") {
    return {
      schema: normalized,
      unwrap: (value) => decodeOptionalNulls(value, applicationSchema),
    };
  }
  return {
    schema: {
      type: "object",
      properties: { result: normalized },
      required: ["result"],
      additionalProperties: false,
    },
    unwrap(value) {
      if (!isJsonObject(value) || !("result" in value)) {
        throw new Error("OpenAI structured output envelope is missing.");
      }
      return decodeOptionalNulls(value["result"], applicationSchema);
    },
  };
}

function normalizeOpenAIStrictSchema(value: unknown): Record<string, unknown> {
  if (!isJsonObject(value)) {
    throw new Error("OpenAI structured output schema must be an object.");
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (key === "$schema") continue;
    normalized[key === "oneOf" ? "anyOf" : key] = normalizeSchemaValue(nested);
  }
  const properties = normalized["properties"];
  if (normalized["type"] === "object" && isJsonObject(properties)) {
    const originallyRequired = new Set(
      Array.isArray(value["required"])
        ? value["required"].filter(
            (item): item is string => typeof item === "string",
          )
        : [],
    );
    for (const [propertyName, propertySchema] of Object.entries(properties)) {
      if (!originallyRequired.has(propertyName)) {
        properties[propertyName] = allowProviderNull(propertySchema);
      }
    }
    normalized["required"] = Object.keys(properties);
    normalized["additionalProperties"] = false;
  }
  return normalized;
}

function allowProviderNull(schema: unknown): unknown {
  if (schemaAllowsNull(schema)) return schema;
  return { anyOf: [schema, { type: "null" }] };
}

function schemaAllowsNull(schema: unknown): boolean {
  if (!isJsonObject(schema)) return false;
  if (
    schema["type"] === "null" ||
    (Array.isArray(schema["type"]) && schema["type"].includes("null"))
  ) {
    return true;
  }
  const union = Array.isArray(schema["anyOf"])
    ? schema["anyOf"]
    : Array.isArray(schema["oneOf"])
      ? schema["oneOf"]
      : [];
  return union.some(schemaAllowsNull);
}

/** Remove only provider-null placeholders for fields optional in the original
 * application schema. Required nullable fields remain intact. */
function decodeOptionalNulls(value: unknown, schema: unknown): unknown {
  if (!isJsonObject(schema)) return value;
  const union = Array.isArray(schema["oneOf"])
    ? schema["oneOf"]
    : Array.isArray(schema["anyOf"])
      ? schema["anyOf"]
      : undefined;
  if (union !== undefined) {
    const matching = union.find((candidate) =>
      schemaBranchMatches(value, candidate),
    );
    return decodeOptionalNulls(value, matching ?? union[0]);
  }
  if (Array.isArray(value)) {
    return value.map((item) => decodeOptionalNulls(item, schema["items"]));
  }
  if (!isJsonObject(value) || schema["type"] !== "object") return value;

  const properties = isJsonObject(schema["properties"])
    ? schema["properties"]
    : {};
  const required = new Set(
    Array.isArray(schema["required"])
      ? schema["required"].filter(
          (item): item is string => typeof item === "string",
        )
      : [],
  );
  const decoded: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (
      nested === null &&
      key in properties &&
      !required.has(key) &&
      !schemaAllowsNull(properties[key])
    ) {
      continue;
    }
    decoded[key] = decodeOptionalNulls(nested, properties[key]);
  }
  return decoded;
}

function schemaBranchMatches(value: unknown, schema: unknown): boolean {
  if (!isJsonObject(value) || !isJsonObject(schema)) return false;
  const properties = schema["properties"];
  if (!isJsonObject(properties)) return false;
  return Object.entries(properties).every(([key, property]) => {
    if (!isJsonObject(property) || !("const" in property)) return true;
    return value[key] === property["const"];
  });
}

function normalizeSchemaValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeSchemaValue);
  return isJsonObject(value) ? normalizeOpenAIStrictSchema(value) : value;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function perform(
  request: typeof globalThis.fetch,
  config: OpenAIGenerationConfig,
  path: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await request(`${OPENAI_API_ROOT}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${Redacted.value(config.apiKey)}`,
        ...init.headers,
      },
    });
  } catch (error: unknown) {
    if (isTransportFailure(error)) {
      throw new OpenAIGenerationError(
        "transient",
        "provider_unavailable",
        "OpenAI could not be reached.",
      );
    }
    throw error;
  }
  if (!response.ok) {
    const transient =
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500;
    throw new OpenAIGenerationError(
      transient ? "transient" : "terminal",
      transient ? "provider_unavailable" : "provider_request_rejected",
      transient
        ? "OpenAI is temporarily unavailable."
        : "OpenAI rejected the governed generation request.",
    );
  }
  return response;
}

async function readJson(response: Response): Promise<unknown> {
  let body: string;
  try {
    body = await response.text();
  } catch (error: unknown) {
    if (isTransportFailure(error)) {
      throw new OpenAIGenerationError(
        "transient",
        "provider_unavailable",
        "OpenAI could not finish its response.",
      );
    }
    throw error;
  }
  try {
    return z.unknown().parse(JSON.parse(body));
  } catch {
    throw new OpenAIGenerationError(
      "terminal",
      "provider_response_invalid",
      "OpenAI returned an unreadable response.",
    );
  }
}

function usageOf(input: z.infer<typeof responseUsageSchema>): GenerationUsage {
  return {
    inputTokens: input.input_tokens,
    outputTokens: input.output_tokens,
    totalTokens: input.total_tokens,
  };
}

function responseParameters(parameters: ModelRouteParameters): object {
  return {
    ...(parameters.temperature === undefined
      ? {}
      : { temperature: parameters.temperature }),
    ...(parameters.topP === undefined ? {} : { top_p: parameters.topP }),
    ...(parameters.maxOutputTokens === undefined
      ? {}
      : { max_output_tokens: parameters.maxOutputTokens }),
    ...(parameters.reasoningEffort === undefined
      ? {}
      : { reasoning: { effort: parameters.reasoningEffort } }),
  };
}

function pngDimensions(bytes: Uint8Array): {
  readonly pixelWidth: number;
  readonly pixelHeight: number;
} {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (
    bytes.byteLength < 24 ||
    signature.some((value, index) => bytes[index] !== value) ||
    String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR"
  ) {
    throw new OpenAIGenerationError(
      "terminal",
      "provider_response_invalid",
      "OpenAI returned an unsafe image encoding.",
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelWidth = view.getUint32(16, false);
  const pixelHeight = view.getUint32(20, false);
  if (
    pixelWidth === 0 ||
    pixelHeight === 0 ||
    pixelWidth > 20_000 ||
    pixelHeight > 20_000
  ) {
    throw new OpenAIGenerationError(
      "terminal",
      "provider_response_invalid",
      "OpenAI returned invalid image dimensions.",
    );
  }
  return { pixelWidth, pixelHeight };
}

export class OpenAIGenerationError extends Error {
  readonly classification: "transient" | "terminal";
  readonly code:
    | "provider_unavailable"
    | "provider_request_rejected"
    | "provider_response_invalid";

  constructor(
    classification: "transient" | "terminal",
    code: OpenAIGenerationError["code"],
    message: string,
  ) {
    super(message);
    this.name = "OpenAIGenerationError";
    this.classification = classification;
    this.code = code;
  }
}
