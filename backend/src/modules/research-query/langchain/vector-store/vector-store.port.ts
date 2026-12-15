import type { TextDocument } from "../document-loader.port";
import type { ChunkMetadata } from "../text-splitter.port";
import type {
  VectorDocumentRecord,
  VectorSearchFilter,
} from "./vector-document.model";

/**
 * Summary returned after indexing chunks into a vector store.
 */
export interface VectorStoreResult {
  documentId: string;
  storedChunksCount: number;
  success: boolean;
}

/**
 * Port interface decoupling retrieval and ingestion workflows from specific vector databases.
 */
export interface VectorStorePort {
  /** Human-readable provider identifier used in logs and error reports. */
  readonly providerName: string;

  /** Persists pre-built vector records idempotently. */
  storeRecords(records: VectorDocumentRecord[]): Promise<void>;

  /** Embeds a text query and returns the top-K most similar document chunks. */
  searchSimilar(
    query: string,
    topK: number,
    filter?: VectorSearchFilter,
  ): Promise<TextDocument<ChunkMetadata>[]>;

  /** Runs similarity search directly with a pre-computed query vector. */
  searchSimilarByVector(
    queryVector: number[],
    topK: number,
    filter?: VectorSearchFilter,
  ): Promise<TextDocument<ChunkMetadata>[]>;

  /** Removes all indexed vectors belonging to a parent document. */
  deleteByDocumentId(documentId: string): Promise<boolean>;
}
