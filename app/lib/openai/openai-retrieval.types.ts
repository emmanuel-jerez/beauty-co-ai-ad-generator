import type {
  ProviderIngestionStatus,
  RetrievalEnvironment,
  RetrievalProjectionOperationId,
  VectorStoreId,
} from "~/schemas/retrieval-projection";

export type ProviderAttributeValue = string | number | boolean;
export type ProviderAttributes = Readonly<
  Record<string, ProviderAttributeValue>
>;

export interface ProviderFile {
  readonly id: string;
  readonly filename: string;
  readonly purpose: string;
  readonly createdAt: number;
}

export interface ProviderVectorStoreFile {
  /** OpenAI currently uses the underlying File ID as this attachment ID. */
  readonly id: string;
  readonly vectorStoreId: string;
  readonly status: ProviderIngestionStatus;
  readonly failureCode:
    "server_error" | "unsupported_file" | "invalid_file" | null;
  readonly attributes: ProviderAttributes;
}

export interface ProviderSearchMatch {
  readonly fileId: string;
  readonly filename: string;
  readonly score: number;
  readonly attributes: ProviderAttributes;
}

export interface OpenAIRetrievalGateway {
  listFiles(input: { readonly signal: AbortSignal }): Promise<ProviderFile[]>;
  listVectorStoreFiles(input: {
    readonly vectorStoreId: VectorStoreId;
    readonly signal: AbortSignal;
  }): Promise<ProviderVectorStoreFile[]>;
  createFile(input: {
    readonly filename: string;
    readonly markdown: string;
    readonly operationId: RetrievalProjectionOperationId;
    readonly signal: AbortSignal;
  }): Promise<ProviderFile>;
  attachFile(input: {
    readonly vectorStoreId: VectorStoreId;
    readonly fileId: string;
    readonly attributes: ProviderAttributes;
    readonly operationId: RetrievalProjectionOperationId;
    readonly signal: AbortSignal;
  }): Promise<ProviderVectorStoreFile>;
  retrieveVectorStoreFile(input: {
    readonly vectorStoreId: VectorStoreId;
    readonly fileId: string;
    readonly signal: AbortSignal;
  }): Promise<ProviderVectorStoreFile | undefined>;
  detachFile(input: {
    readonly vectorStoreId: VectorStoreId;
    readonly fileId: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
  deleteFile(input: {
    readonly fileId: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
  search(input: {
    readonly environment: RetrievalEnvironment;
    readonly vectorStoreId: VectorStoreId;
    readonly query: string;
    readonly maxResults: number;
    readonly signal: AbortSignal;
  }): Promise<ProviderSearchMatch[]>;
}
