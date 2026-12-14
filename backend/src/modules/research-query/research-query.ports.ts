import type {
  DocumentLoaderPort,
  DocumentMetadata,
  ResearchDocumentFile,
} from "./langchain/document-loader.port";
import { LARGE_DOCUMENT_THRESHOLD_BYTES } from "./langchain/document-loader.port";
import type {
  ChunkMetadata,
  TextSplitterConfig,
  TextSplitterPort,
} from "./langchain/text-splitter.port";
import type { IngestionGraphStateType } from "./langgraph/ingestion-graph.types";
import type { ResearchStateType } from "./research-state";

export { LARGE_DOCUMENT_THRESHOLD_BYTES };

export type {
  ChunkMetadata,
  DocumentLoaderPort,
  DocumentMetadata,
  ResearchDocumentFile,
  TextSplitterConfig,
  TextSplitterPort,
};

/**
 * Port interface for executing the compiled research workflow graph.
 */
export interface ResearchWorkflowRunnerPort {
  run(initialState: Partial<ResearchStateType>): Promise<ResearchStateType>;
}

/**
 * Port interface for executing the crash-resilient document ingestion workflow.
 */
export interface IngestionWorkflowRunnerPort {
  run(
    initialState: Partial<IngestionGraphStateType>,
  ): Promise<IngestionGraphStateType>;
}

/**
 * Factory creating an isolated ingestion workflow runner with custom tracking options.
 */
export type IngestionWorkflowFactory = (config?: {
  trackExecutionSteps?: boolean;
}) => IngestionWorkflowRunnerPort;
