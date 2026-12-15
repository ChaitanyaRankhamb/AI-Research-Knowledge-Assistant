import type {
  DocumentLoaderPort,
  DocumentMetadata,
  ResearchDocumentFile,
  TextDocument,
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
  TextDocument,
  TextSplitterConfig,
  TextSplitterPort,
};

/**
 * Port interface defining the node and router handlers consumed by ResearchGraphWorkflow.
 */
export interface ResearchGraphNodesPort {
  routeByDocumentMode(
    state: ResearchStateType,
  ): "retrievalNode" | "prepareResearchStepNode";
  plannerNode(state: ResearchStateType): Promise<Partial<ResearchStateType>>;
  replanNode(state: ResearchStateType): Promise<Partial<ResearchStateType>>;
  ingestionNode(state: ResearchStateType): Promise<Partial<ResearchStateType>>;
  retrievalNode(state: ResearchStateType): Promise<Partial<ResearchStateType>>;
  executeConcurrentResearchStepsNode(
    state: ResearchStateType,
  ): Promise<Partial<ResearchStateType>>;
  generateAnswerNode(
    state: ResearchStateType,
  ): Promise<Partial<ResearchStateType>>;
}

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
