import type { ChunkMetadata } from "../text-splitter.port";

/**
 * Document chunk paired with its generated vector embedding.
 */
export interface EmbeddedDocumentChunk {
  id: string;
  pageContent: string;
  metadata: ChunkMetadata;
  embedding: number[];
}

/**
 * Provider-neutral embedding request overrides.
 */
export interface EmbeddingConfig {
  modelName?: string;
  dimensions?: number;
}

/**
 * Port interface decoupling vector storage and ingestion from embedding providers.
 */
export interface EmbeddingPort {
  /** Human-readable provider identifier used in logs and error reports. */
  readonly providerName: string;

  /** Vector dimensionality produced by the active embedding model. */
  readonly dimensions: number;

  /** Generates vector embeddings for a batch of chunk texts. */
  embedBatch(
    texts: string[],
    config?: Partial<EmbeddingConfig>,
  ): Promise<number[][]>;

  /** Generates a single vector embedding for a user search query. */
  embedQuery(
    query: string,
    config?: Partial<EmbeddingConfig>,
  ): Promise<number[]>;
}
