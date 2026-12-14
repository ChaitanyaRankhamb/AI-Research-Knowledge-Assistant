import type { Document } from "@langchain/core/documents";

/**
 * Default threshold above which uploaded or pasted content enters the full
 * chunking and vector-store ingestion workflow.
 */
export const LARGE_DOCUMENT_THRESHOLD_BYTES = 0.5 * 1024 * 1024;

export interface DocumentMetadata {
  source: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  page?: number;
  totalPages?: number;
  [key: string]: unknown;
}

export type ResearchDocumentFile = Pick<
  Express.Multer.File,
  "originalname" | "mimetype" | "size" | "buffer"
>;

/**
 * Port interface decoupling research workflows and ingestion nodes from
 * the concrete DocumentLoader class.
 */
export interface DocumentLoaderPort {
  isLargeDocument(sizeInBytes: number): boolean;
  loadDocument(
    file: ResearchDocumentFile,
  ): Promise<Document<DocumentMetadata>[]>;
  extractRawText(file: ResearchDocumentFile): Promise<string>;
}
