
import { Document } from "@langchain/core/documents";
import { Annotation, END, START, StateGraph, type CompiledStateGraph } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import {
  chunkStorageRepo,
  researchExecutionRepo,
  runInTransaction,
} from "../../../database";
import type { TransactionRunner } from "../../../entities/common/persistence";
import type { IChunkStorageRepository } from "../../../entities/chunk-storage/chunkStorageRepo";
import type { IResearchExecutionRepository } from "../../../entities/research-execution/researchExecutionRepo";
import { INGESTION_EXECUTION_STEPS } from "../../../entities/research-execution/researchExecution";
import {
  documentLoader,
  type DocumentMetadata,
  type DocumentLoader,
  type ResearchDocumentFile,
} from "../langchain/document-loader";
import {
  embeddingProvider,
  type EmbeddingPort,
} from "../langchain/embedding";
import {
  textSplitterService,
  type TextSplitterService,
} from "../langchain/text-splitter";
import {
  vectorStoreProvider,
  type VectorStorePort,
} from "../langchain/vector-store";
import {
  fileService,
  type DocumentFileStoragePort,
} from "../object-storage";
import { extractDocumentNode } from "./nodes/ingestionNodes/extract-document.node.js";
import { splitIntoChunksNode } from "./nodes/ingestionNodes/split-into-chunks.node.js";
import { processEmbeddingsNode } from "./nodes/ingestionNodes/process-embeddings.node.js";
import { storeVectorsNode } from "./nodes/ingestionNodes/store-vectors.node.js";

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

// Configurable settings for embedding, Qdrant storage, and execution tracking.
export interface IngestionGraphConfig {
  embeddingBatchSize?: number; // Number of chunks sent for embedding in one batch.
  embeddingBatchDelayMs?: number; // Optional delay between embedding batches.
  qdrantBatchSize?: number; // Number of chunks stored in Qdrant per batch.
  chunkLeaseMs?: number; // How long a worker can own a chunk before its lease expires.
  trackExecutionSteps?: boolean; // Whether to track ingestion steps in MongoDB.
}

// Defines the external services used by the ingestion workflow.
// Dependencies are injected to make the workflow easier to test and maintain.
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
  documentLoader: Pick<DocumentLoader, "loadDocument">;
  textSplitter: Pick<TextSplitterService, "splitDocuments"> &
    Partial<Pick<TextSplitterService, "splitText">>;
  embeddingService: Pick<EmbeddingPort, "embedBatch">;
  vectorStore: Pick<VectorStorePort, "storeRecords"> &
    Partial<Pick<VectorStorePort, "providerName">>;
  runTransaction: TransactionRunner;
}

/**
 * Four-node crash-resilient ingestion workflow.
 *
 * 1. Extract text from the original document.
 * 2. Split extracted text into smaller chunks.
 * 3. Generate embeddings for stored chunks.
 * 4. Store embedded chunks in Qdrant.
 *
 * MongoDB ChunkStorage maintains the progress of individual chunks.
 * This allows another worker to resume unfinished work after a crash.
 */
export class IngestionGraphWorkflow {
  private readonly deps: IngestionGraphDependencies;
  private readonly config: Required<IngestionGraphConfig>;
  private readonly compiledGraph: CompiledStateGraph<
    IngestionGraphStateType,
    Partial<IngestionGraphStateType>,
    string
  >;

  constructor(
    deps: Partial<IngestionGraphDependencies> = {},
    config: IngestionGraphConfig = {},
  ) {
    // Use injected dependencies when provided; otherwise use default services.
    this.deps = {
      chunkStorageRepo: deps.chunkStorageRepo ?? chunkStorageRepo,
      executionRepo: deps.executionRepo ?? researchExecutionRepo,
      fileService: deps.fileService ?? fileService,
      documentLoader: deps.documentLoader ?? documentLoader,
      textSplitter: deps.textSplitter ?? textSplitterService,
      embeddingService: deps.embeddingService ?? embeddingProvider,
      vectorStore: deps.vectorStore ?? vectorStoreProvider,
      runTransaction: deps.runTransaction ?? runInTransaction,
    };

    // Load configuration from constructor arguments or environment variables.
    this.config = {
      embeddingBatchSize:
        config.embeddingBatchSize ??
        Number(process.env.INGESTION_EMBEDDING_BATCH_SIZE || 10),
      embeddingBatchDelayMs:
        config.embeddingBatchDelayMs ??
        Number(process.env.INGESTION_EMBEDDING_BATCH_DELAY_MS ?? 0),
      qdrantBatchSize:
        config.qdrantBatchSize ??
        Number(process.env.INGESTION_QDRANT_BATCH_SIZE || 100),
      chunkLeaseMs:
        config.chunkLeaseMs ??
        Number(process.env.INGESTION_CHUNK_LEASE_MS || 120_000),
      trackExecutionSteps: config.trackExecutionSteps ?? true,
    };

    // Build and compile the LangGraph workflow once during initialization.
    this.compiledGraph = this.buildWorkflow();
  }

  // Creates the graph and defines the execution order of ingestion nodes.
  private buildWorkflow(): CompiledStateGraph<
    IngestionGraphStateType,
    Partial<IngestionGraphStateType>,
    string
  > {
    const workflow = new StateGraph(IngestionGraphState)
      // Step 1: Extract text from the uploaded document.
      .addNode("extractDocument", (state) =>
        extractDocumentNode(state, this.deps, this.config),
      )
      // Step 2: Split the extracted text into smaller chunks.
      .addNode("splitIntoChunks", (state) =>
        splitIntoChunksNode(state, this.deps, this.config),
      )
      // Step 3: Generate embeddings for chunks using the embedding service.
      .addNode("processEmbeddings", (state) =>
        processEmbeddingsNode(state, this.deps, this.config),
      )
      // Step 4: Store successfully embedded chunks in the vector store.
      .addNode("storeInQdrant", (state) =>
        storeVectorsNode(state, this.deps, this.config),
      )
      // Connect nodes to execute them sequentially.
      .addEdge(START, "extractDocument")
      .addEdge("extractDocument", "splitIntoChunks")
      .addEdge("splitIntoChunks", "processEmbeddings")
      .addEdge("processEmbeddings", "storeInQdrant")
      .addEdge("storeInQdrant", END);

    // Compile the graph so it can be executed using invoke().
    return workflow.compile() as unknown as CompiledStateGraph<
      IngestionGraphStateType,
      Partial<IngestionGraphStateType>,
      string
    >;
  }

  // Entry point called by the worker to start document ingestion.
  public async run(
    initialState: Partial<IngestionGraphStateType>,
  ): Promise<IngestionGraphStateType> {
    // Reuse existing IDs when retrying; generate new IDs when starting fresh.
    const ingestionId = initialState.ingestionId || randomUUID();
    const workerId = initialState.workerId || randomUUID();

    // Create execution-step records in MongoDB for monitoring and tracking.
    if (this.config.trackExecutionSteps) {
      await this.deps.executionRepo.ensureSteps(
        ingestionId,
        INGESTION_EXECUTION_STEPS,
        "ingestionNode",
      );
    }

    // Initialize the graph state and execute the complete ingestion workflow.
    return (await this.compiledGraph.invoke({
      ...initialState,
      ingestionId,
      workerId,
      documentVersion: initialState.documentVersion ?? 1,
      ingestionStatus: "processing",
      totalLoadedDocs: initialState.totalLoadedDocs ?? 0,
      totalChunks: initialState.totalChunks ?? 0,
      totalPastedChunks: initialState.totalPastedChunks ?? 0,
    })) as IngestionGraphStateType;
  }
}

// Shared workflow instance used by the application.
export const ingestionGraphWorkflow = new IngestionGraphWorkflow();
