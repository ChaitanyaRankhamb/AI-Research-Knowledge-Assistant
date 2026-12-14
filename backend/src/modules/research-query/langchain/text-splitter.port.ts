import type { Document } from "@langchain/core/documents";
import type { DocumentMetadata } from "./document-loader.port";

/**
 * Metadata attached to each split chunk, extending the original DocumentMetadata.
 */
export interface ChunkMetadata extends DocumentMetadata {
  chunkIndex: number;
  totalChunks: number;
  characterCount: number;
}

/**
 * Configuration options for text chunking.
 */
export interface TextSplitterConfig {
  chunkSize: number;
  chunkOverlap: number;
  separators?: string[];
}

/**
 * Port interface decoupling document chunking callers from TextSplitterService.
 */
export interface TextSplitterPort {
  splitDocuments(
    documents: Document<DocumentMetadata>[],
    config?: Partial<TextSplitterConfig>,
  ): Promise<Document<ChunkMetadata>[]>;
  splitText?(
    text: string,
    config?: Partial<TextSplitterConfig>,
  ): Promise<string[]>;
}
