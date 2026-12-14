import type { Document } from "@langchain/core/documents";
import { Annotation } from "@langchain/langgraph";
import type { TransactionRunner } from "../../../entities/common/persistence";
import type { IChunkStorageRepository } from "../../../entities/chunk-storage/chunkStorageRepo";
import type { IResearchExecutionRepository } from "../../../entities/research-execution/researchExecutionRepo";
import type {
  DocumentLoaderPort,
  DocumentMetadata,
  ResearchDocumentFile,
} from "../langchain/document-loader.port";
import type { EmbeddingPort } from "../langchain/embedding/embedding.port";
import type { TextSplitterPort } from "../langchain/text-splitter.port";
import type { VectorStorePort } from "../langchain/vector-store/vector-store.port";
import type { DocumentFileStoragePort } from "../object-storage/object-storage.port";

// Defines the data shared between all four ingestion nodes.
export const IngestionGraphState = Annotation.Root({
  ingestionId: Annotation<string>(), // Unique ID for this ingestion process.
  workerId: Annotation<string>(), // Identifies the worker processing this ingestion.
  documentId: Annotation<string>(), // ID of the original document.
  documentVersion: Annotation<number>(), // Version of the document being processed.
  storagePath: Annotation<string | undefined>(), // Object storage path of the uploaded document.
  fileName: Annotation<string>(), // Original document name.
  mimeType: Annotation<string>(), // Document format, such as PDF or DOCX.
  sizeBytes: Annotation<number>(), // Original document size.
  rawDocument: Annotation<ResearchDocumentFile | null | undefined>(), // Raw uploaded document.
  pastedText: Annotation<string | undefined>(), // Text directly provided by the user.
  pastedTextSizeBytes: Annotation<number | undefined>(), // Size of the pasted text.
  hasLargeDocument: Annotation<boolean>(), // Indicates whether document ingestion is required.
  hasLargePastedText: Annotation<boolean>(), // Indicates whether pasted-text ingestion is required.
  extractedDocuments: Annotation<Document<DocumentMetadata>[] | undefined>(), // Extracted LangChain documents.
  totalLoadedDocs: Annotation<number>(), // Total number of extracted documents.
  totalChunks: Annotation<number>(), // Total number of generated chunks.
  totalPastedChunks: Annotation<number>(), // Chunks generated from pasted text.
  ingestionStatus: Annotation<"pending" | "processing" | "completed" | "failed">(), // Overall ingestion status.
});

export type IngestionGraphStateType = typeof IngestionGraphState.State;

// Configurable settings for embedding, vector storage, and execution tracking.
export interface IngestionGraphConfig {
  embeddingBatchSize?: number; // Number of chunks sent for embedding in one batch.
  embeddingBatchDelayMs?: number; // Optional delay between embedding batches.
  qdrantBatchSize?: number; // Number of chunks stored in the vector store per batch.
  chunkLeaseMs?: number; // How long a worker can own a chunk before its lease expires.
  trackExecutionSteps?: boolean; // Whether to track ingestion steps in MongoDB.
}

// Defines the port-level external services used by the ingestion workflow.
// Separated from ingestion-graph.ts so ingestion nodes do not create circular imports.
export interface IngestionGraphDependencies {
  chunkStorageRepo: Pick<
    IChunkStorageRepository,
    | "insertAllInTransaction"
    | "countByIngestionId"
    | "claimChunksForEmbedding"
    | "saveEmbeddingsCompleted"
    | "releaseEmbeddingLeases"
    | "claimChunksForStorage"
    | "markStorageCompleted"
    | "releaseStorageLeases"
    | "hasActiveLease"
    | "getStatusSummary"
  >;
  executionRepo: Pick<
    IResearchExecutionRepository,
    | "ensureSteps"
    | "getSteps"
    | "claimStep"
    | "heartbeatStep"
    | "completeStep"
    | "failStep"
  >;
  fileService: Pick<DocumentFileStoragePort, "getDocumentBuffer"> &
    Partial<Pick<DocumentFileStoragePort, "providerName">>;
  documentLoader: Pick<DocumentLoaderPort, "loadDocument">;
  textSplitter: TextSplitterPort;
  embeddingService: Pick<EmbeddingPort, "embedBatch">;
  vectorStore: Pick<VectorStorePort, "storeRecords"> &
    Partial<Pick<VectorStorePort, "providerName">>;
  runTransaction: TransactionRunner;
}
