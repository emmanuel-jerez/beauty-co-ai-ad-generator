import * as Redacted from "effect/Redacted";
import { z } from "zod";

import { isTransportFailure } from "~/lib/net/transport-errors.server";
import {
  providerIngestionStatusSchema,
  providerObjectIdSchema,
} from "~/schemas/retrieval-projection";

import type { OpenAIRetrievalConfig } from "./openai-env.server";
import { OpenAIRetrievalError } from "./retrieval-projection-errors.server";
import { RETRIEVAL_ATTRIBUTE_KEYS } from "./retrieval-projection-policy";
import type {
  OpenAIRetrievalGateway,
  ProviderAttributes,
  ProviderFile,
  ProviderSearchMatch,
  ProviderVectorStoreFile,
} from "./openai-retrieval.types";

const OPENAI_API_ROOT = "https://api.openai.com/v1";
const PAGE_LIMIT = 100;
const MAX_PAGES = 1_000;

const providerAttributeValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
]);
const providerAttributesSchema = z.record(
  z.string(),
  providerAttributeValueSchema,
);

const fileSchema = z.object({
  id: providerObjectIdSchema,
  filename: z.string().trim().min(1),
  purpose: z.string().trim().min(1),
  created_at: z.number().int().nonnegative(),
});

const vectorStoreFileSchema = z.object({
  id: providerObjectIdSchema,
  vector_store_id: providerObjectIdSchema,
  status: providerIngestionStatusSchema,
  last_error: z
    .object({
      code: z.enum(["server_error", "unsupported_file", "invalid_file"]),
      message: z.string(),
    })
    .nullable()
    .optional(),
  attributes: providerAttributesSchema.nullable().optional(),
});

const listPageSchema = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item),
    has_more: z.boolean(),
    last_id: z.string().nullable().optional(),
  });

const searchResponseSchema = z.object({
  data: z.array(
    z.object({
      file_id: providerObjectIdSchema,
      filename: z.string().trim().min(1),
      score: z.number().min(0).max(1),
      attributes: providerAttributesSchema.nullable().optional(),
    }),
  ),
});

export interface OpenAIRetrievalGatewayOptions {
  readonly config: OpenAIRetrievalConfig;
  readonly fetch?: typeof globalThis.fetch;
}

/** Native fetch boundary: one HTTP attempt per method and no hidden retries. */
export function createOpenAIRetrievalGateway(
  options: OpenAIRetrievalGatewayOptions,
): OpenAIRetrievalGateway {
  const request: typeof globalThis.fetch = options.fetch ?? globalThis.fetch;

  return {
    async listFiles(input): Promise<ProviderFile[]> {
      const rows = await listAll({
        request,
        config: options.config,
        path: "/files",
        initialQuery: { purpose: "user_data", order: "asc" },
        schema: fileSchema,
        operation: "list owned Files",
        signal: input.signal,
      });
      return rows.map(fileFromProvider);
    },

    async listVectorStoreFiles(input): Promise<ProviderVectorStoreFile[]> {
      const rows = await listAll({
        request,
        config: options.config,
        path: `/vector_stores/${encodeURIComponent(input.vectorStoreId)}/files`,
        initialQuery: { order: "asc" },
        schema: vectorStoreFileSchema,
        operation: "list vector-store files",
        signal: input.signal,
      });
      return rows.map(vectorStoreFileFromProvider);
    },

    async createFile(input): Promise<ProviderFile> {
      const form = new FormData();
      form.append("purpose", "user_data");
      form.append(
        "file",
        new Blob([input.markdown], { type: "text/markdown" }),
        input.filename,
      );
      const response = await performRequest({
        request,
        config: options.config,
        path: "/files",
        operation: "create retrieval File",
        signal: input.signal,
        init: {
          method: "POST",
          headers: { "Idempotency-Key": input.operationId },
          body: form,
        },
      });
      return fileFromProvider(
        await parseJson(response, fileSchema, "create retrieval File"),
      );
    },

    async attachFile(input): Promise<ProviderVectorStoreFile> {
      const response = await performRequest({
        request,
        config: options.config,
        path: `/vector_stores/${encodeURIComponent(input.vectorStoreId)}/files`,
        operation: "attach retrieval File",
        signal: input.signal,
        init: jsonRequest(
          "POST",
          {
            file_id: input.fileId,
            attributes: input.attributes,
          },
          input.operationId,
        ),
      });
      return vectorStoreFileFromProvider(
        await parseJson(
          response,
          vectorStoreFileSchema,
          "attach retrieval File",
        ),
      );
    },

    async retrieveVectorStoreFile(
      input,
    ): Promise<ProviderVectorStoreFile | undefined> {
      const response = await performRequest({
        request,
        config: options.config,
        path: `/vector_stores/${encodeURIComponent(input.vectorStoreId)}/files/${encodeURIComponent(input.fileId)}`,
        operation: "retrieve vector-store file",
        signal: input.signal,
        allowNotFound: true,
      });
      if (response === undefined) return undefined;
      return vectorStoreFileFromProvider(
        await parseJson(
          response,
          vectorStoreFileSchema,
          "retrieve vector-store file",
        ),
      );
    },

    async detachFile(input): Promise<void> {
      await performRequest({
        request,
        config: options.config,
        path: `/vector_stores/${encodeURIComponent(input.vectorStoreId)}/files/${encodeURIComponent(input.fileId)}`,
        operation: "detach vector-store file",
        signal: input.signal,
        allowNotFound: true,
        init: { method: "DELETE" },
      });
    },

    async deleteFile(input): Promise<void> {
      await performRequest({
        request,
        config: options.config,
        path: `/files/${encodeURIComponent(input.fileId)}`,
        operation: "delete retrieval File",
        signal: input.signal,
        allowNotFound: true,
        init: { method: "DELETE" },
      });
    },

    async search(input): Promise<ProviderSearchMatch[]> {
      const response = await performRequest({
        request,
        config: options.config,
        path: `/vector_stores/${encodeURIComponent(input.vectorStoreId)}/search`,
        operation: "search retrieval vector store",
        signal: input.signal,
        init: jsonRequest("POST", {
          query: input.query,
          max_num_results: input.maxResults,
          filters: {
            type: "and",
            filters: [
              {
                type: "eq",
                key: RETRIEVAL_ATTRIBUTE_KEYS.environment,
                value: input.environment,
              },
              {
                type: "eq",
                key: RETRIEVAL_ATTRIBUTE_KEYS.purpose,
                value: "library_reference",
              },
              {
                type: "eq",
                key: RETRIEVAL_ATTRIBUTE_KEYS.approvalState,
                value: "approved",
              },
            ],
          },
        }),
      });
      const parsed = await parseJson(
        response,
        searchResponseSchema,
        "search retrieval vector store",
      );
      return parsed.data.map((result): ProviderSearchMatch => ({
        fileId: result.file_id,
        filename: result.filename,
        score: result.score,
        attributes: result.attributes ?? {},
      }));
    },
  };
}

interface ListAllOptions<T extends z.ZodType> {
  readonly request: typeof globalThis.fetch;
  readonly config: OpenAIRetrievalConfig;
  readonly path: string;
  readonly initialQuery: Readonly<Record<string, string>>;
  readonly schema: T;
  readonly operation: string;
  readonly signal: AbortSignal;
}

async function listAll<T extends z.ZodType>(
  options: ListAllOptions<T>,
): Promise<Array<z.output<T>>> {
  const rows: Array<z.output<T>> = [];
  let after: string | undefined;
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber += 1) {
    const query = new URLSearchParams({
      ...options.initialQuery,
      limit: String(PAGE_LIMIT),
      ...(after === undefined ? {} : { after }),
    });
    const response = await performRequest({
      request: options.request,
      config: options.config,
      path: `${options.path}?${query.toString()}`,
      operation: options.operation,
      signal: options.signal,
    });
    const page = await parseJson(
      response,
      listPageSchema(options.schema),
      options.operation,
    );
    rows.push(...page.data);
    if (!page.has_more) return rows;
    if (
      page.last_id === undefined ||
      page.last_id === null ||
      page.last_id === after
    ) {
      throw invalidResponse(options.operation);
    }
    after = page.last_id;
  }
  throw invalidResponse(options.operation);
}

interface RequestOptions {
  readonly request: typeof globalThis.fetch;
  readonly config: OpenAIRetrievalConfig;
  readonly path: string;
  readonly operation: string;
  readonly signal: AbortSignal;
  readonly allowNotFound?: boolean;
  readonly init?: RequestInit;
}

async function performRequest(
  options: RequestOptions,
): Promise<Response | undefined> {
  let response: Response;
  try {
    const suppliedHeaders = new Headers(options.init?.headers);
    suppliedHeaders.set(
      "Authorization",
      `Bearer ${Redacted.value(options.config.apiKey)}`,
    );
    response = await options.request(`${OPENAI_API_ROOT}${options.path}`, {
      ...options.init,
      headers: suppliedHeaders,
      signal: options.signal,
    });
  } catch (error: unknown) {
    if (options.signal.aborted) {
      throw providerError(
        "transient",
        "deadline",
        `OpenAI did not finish the ${options.operation} operation before its deadline.`,
      );
    }
    if (isTransportFailure(error)) {
      throw providerError(
        "transient",
        "transport",
        `OpenAI could not be reached for the ${options.operation} operation.`,
      );
    }
    throw error;
  }

  if (options.allowNotFound === true && response.status === 404) {
    return undefined;
  }
  if (!response.ok) throw httpFailure(response.status, options.operation);
  return response;
}

async function parseJson<T extends z.ZodType>(
  response: Response | undefined,
  schema: T,
  operation: string,
): Promise<z.output<T>> {
  if (response === undefined) throw invalidResponse(operation);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw invalidResponse(operation);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw invalidResponse(operation);
  return parsed.data;
}

function jsonRequest(
  method: "POST",
  body: unknown,
  operationId?: string,
): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(operationId === undefined ? {} : { "Idempotency-Key": operationId }),
    },
    body: JSON.stringify(body),
  };
}

function fileFromProvider(row: z.output<typeof fileSchema>): ProviderFile {
  return {
    id: row.id,
    filename: row.filename,
    purpose: row.purpose,
    createdAt: row.created_at,
  };
}

function vectorStoreFileFromProvider(
  row: z.output<typeof vectorStoreFileSchema>,
): ProviderVectorStoreFile {
  return {
    id: row.id,
    vectorStoreId: row.vector_store_id,
    status: row.status,
    failureCode: row.last_error?.code ?? null,
    attributes: (row.attributes ?? {}) satisfies ProviderAttributes,
  };
}

function httpFailure(status: number, operation: string): OpenAIRetrievalError {
  if (status === 404) {
    return providerError(
      "terminal",
      "provider_not_found",
      `OpenAI could not find the provider object for the ${operation} operation.`,
    );
  }
  if (status === 429) {
    return providerError(
      "transient",
      "rate_limited",
      `OpenAI rate-limited the ${operation} operation.`,
    );
  }
  if (status === 408 || status === 409 || status >= 500) {
    return providerError(
      "transient",
      "provider_server",
      `OpenAI could not complete the ${operation} operation yet.`,
    );
  }
  return providerError(
    "terminal",
    "provider_request",
    `OpenAI rejected the ${operation} operation.`,
  );
}

function invalidResponse(operation: string): OpenAIRetrievalError {
  return providerError(
    "transient",
    "invalid_response",
    `OpenAI returned an unreadable response for the ${operation} operation.`,
  );
}

function providerError(
  classification: OpenAIRetrievalError["classification"],
  code: string,
  message: string,
): OpenAIRetrievalError {
  return new OpenAIRetrievalError({ classification, code, message });
}
