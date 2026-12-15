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

/**
 * Provider-neutral document DTO decoupled from LangChain's Document class.
 */
export interface TextDocument<TMetadata = Record<string, unknown>> {
  id?: string;
  pageContent: string;
  metadata: TMetadata;
}

/**
 * Minimal uploaded file contract decoupled from HTTP upload middleware types.
 */
export interface ResearchDocumentFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/**
 * Port interface decoupling research workflows and ingestion nodes from
 * the concrete DocumentLoader class.
 */
export interface DocumentLoaderPort {
  isLargeDocument(sizeInBytes: number): boolean;
  loadDocument(
    file: ResearchDocumentFile,
  ): Promise<TextDocument<DocumentMetadata>[]>;
  extractRawText(file: ResearchDocumentFile): Promise<string>;
}
