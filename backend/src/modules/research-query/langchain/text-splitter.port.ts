import type { DocumentMetadata, TextDocument } from "./document-loader.port";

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
    documents: TextDocument<DocumentMetadata>[],
    config?: Partial<TextSplitterConfig>,
  ): Promise<TextDocument<ChunkMetadata>[]>;
  splitText?(
    text: string,
    config?: Partial<TextSplitterConfig>,
  ): Promise<string[]>;
}
