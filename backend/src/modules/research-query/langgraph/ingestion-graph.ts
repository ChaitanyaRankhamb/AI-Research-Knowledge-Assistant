import {
  END,
  START,
  StateGraph,
  type CompiledStateGraph,
} from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import {
  chunkStorageRepo,
  researchExecutionRepo,
  runInTransaction,
} from "../../../database";
import { INGESTION_EXECUTION_STEPS } from "../../../entities/research-execution/researchExecution";
import { documentLoader } from "../langchain/document-loader";
import { embeddingProvider } from "../langchain/embedding";
import { textSplitterService } from "../langchain/text-splitter";
import { vectorStoreProvider } from "../langchain/vector-store";
import { fileService } from "../object-storage";
import type {
  IngestionWorkflowFactory,
  IngestionWorkflowRunnerPort,
} from "../research-query.ports";
import {
  IngestionGraphState,
  type IngestionGraphConfig,
  type IngestionGraphDependencies,
  type IngestionGraphStateType,
} from "./ingestion-graph.types";
import { extractDocumentNode } from "./nodes/ingestionNodes/extract-document.node.js";
import { splitIntoChunksNode } from "./nodes/ingestionNodes/split-into-chunks.node.js";
import { processEmbeddingsNode } from "./nodes/ingestionNodes/process-embeddings.node.js";
import { storeVectorsNode } from "./nodes/ingestionNodes/store-vectors.node.js";

export { IngestionGraphState };
export type {
  IngestionGraphConfig,
  IngestionGraphDependencies,
  IngestionGraphStateType,
};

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
export class IngestionGraphWorkflow implements IngestionWorkflowRunnerPort {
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

// Shared workflow instance and factory used by the composition boundary.
export const ingestionGraphWorkflow = new IngestionGraphWorkflow();

export const createIngestionGraphWorkflow: IngestionWorkflowFactory = (
  config = {},
) => new IngestionGraphWorkflow({}, config);
