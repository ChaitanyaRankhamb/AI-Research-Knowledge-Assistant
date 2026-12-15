import { Document } from "@langchain/core/documents";
import type { DocumentMetadata, TextDocument } from "./document-loader.port";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type {
  ChunkMetadata,
  TextSplitterConfig,
  TextSplitterPort,
} from "./text-splitter.port";

export type { ChunkMetadata, TextSplitterConfig, TextSplitterPort };

/**
 * Step 2: Text Splitter / Chunking Service
 *
 * Breaks large documents into smaller, semantically coherent chunks
 * suitable for embedding models and vector retrieval.
 */
export class TextSplitterService implements TextSplitterPort {
  /**
   * Default chunk size in characters.
   * Suitable for standard LLM context windows and embedding models.
   */
  public static readonly DEFAULT_CHUNK_SIZE = 4000; 

  /**
   * Default overlap in characters.
   * Ensures semantic continuity between adjacent chunks so context is not lost at boundaries.
   */
  public static readonly DEFAULT_CHUNK_OVERLAP = 200;

  /**
   * Creates an instance of RecursiveCharacterTextSplitter configured with options or defaults.
   */
  private createSplitter(
    config?: Partial<TextSplitterConfig>,
  ): RecursiveCharacterTextSplitter {
    const chunkSize =
      config?.chunkSize ?? TextSplitterService.DEFAULT_CHUNK_SIZE;
    const chunkOverlap =
      config?.chunkOverlap ?? TextSplitterService.DEFAULT_CHUNK_OVERLAP;

    if (chunkOverlap >= chunkSize) {
      throw new Error(
        `chunkOverlap (${chunkOverlap}) must be strictly smaller than chunkSize (${chunkSize}).`,
      );
    }

    return new RecursiveCharacterTextSplitter({
      chunkSize,
      chunkOverlap,
      separators: config?.separators,
    });
  }

  /**
   * Step 2 Method: Split raw loaded documents into chunks.
   *
   * @param documents Array of raw TextDocument items from DocumentLoaderPort
   * @param config Optional custom chunk size and overlap
   * @returns Array of chunked TextDocument items with ChunkMetadata
   */
  public async splitDocuments(
    documents: TextDocument<DocumentMetadata>[],
    config?: Partial<TextSplitterConfig>,
  ): Promise<TextDocument<ChunkMetadata>[]> {
    if (!documents || documents.length === 0) {
      console.warn(
        "[Ingestion Pipeline: Step 2 - Text Splitter] No documents provided to split.",
      );
      return [];
    }

    console.log(
      `[Ingestion Pipeline: Step 2 - Text Splitter] Splitting ${documents.length} document(s)...`,
    );

    const splitter = this.createSplitter(config);
    const langChainDocs = documents.map(
      (doc) =>
        new Document<DocumentMetadata>({
          id: doc.id,
          pageContent: doc.pageContent,
          metadata: doc.metadata,
        }),
    );
    const rawSplits = await splitter.splitDocuments(langChainDocs); // it will split the document into chunks.
    const totalChunks = rawSplits.length;

    console.log(
      `[Ingestion Pipeline: Step 2 - Text Splitter] Successfully created ${totalChunks} chunk(s).`,
    );

    return rawSplits.map((split, index) => {
      const metadata: ChunkMetadata = {
        ...(split.metadata as DocumentMetadata), // 1. Preserve original metadata
        chunkIndex: index + 1,                   // 2. Add 1-based sequential position
        totalChunks,                             // 3. Total chunk count
        characterCount: split.pageContent.length,// 4. Chunk character length
      };

      return {
        pageContent: split.pageContent,
        metadata,
      };
    });
  }

  /**
   * Helper method to split raw text string directly without Document wrapper.
   *
   * @param text Raw text string
   * @param config Optional custom chunk size and overlap
   * @returns Array of chunked text strings
   */
  public async splitText(
    text: string,
    config?: Partial<TextSplitterConfig>,
  ): Promise<string[]> {
    if (!text || text.trim().length === 0) {
      return [];
    }

    console.log(
      `[Ingestion Pipeline: Step 2 - Text Splitter] Splitting raw text string (${text.length} characters)...`,
    );

    const splitter = this.createSplitter(config);
    return await splitter.splitText(text);
  }
}

export const textSplitterService = new TextSplitterService();
