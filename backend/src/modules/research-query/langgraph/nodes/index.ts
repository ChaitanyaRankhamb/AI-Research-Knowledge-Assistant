import { researchExecutionRepo } from "../../../../database";
import { llmProvider, type LlmPort } from "../../llm";
import {
  vectorStoreProvider,
  type VectorStorePort,
} from "../../langchain/vector-store";
import {
  webSearchProvider,
  type WebSearchPort,
} from "../../search";
import type { ResearchStateType } from "../../research-state";
import { plannerNode } from "./langgraphNodes/planner.node.js";
import { replanNode } from "./langgraphNodes/replan.node.js";
import { generateAnswerNode } from "./langgraphNodes/generate-answer.node.js";
import {
  executeConcurrentResearchStepsNode,
  executeResearchStepNode,
  type ResearchStepExecutionRepo,
} from "./langgraphNodes/execute-research-step.node.js";
import { prepareResearchStepNode } from "./langgraphNodes/prepare-research-step.node.js";
import { ingestionNode } from "./ingestionNodes/ingestion.node.js";
import { retrievalNode } from "./langgraphNodes/retrieval.node.js";
import { routeByDocumentMode } from "./langgraphNodes/route-by-document-mode";
import { routeAfterResearchStep } from "./langgraphNodes/route-after-research-step";

export class ResearchGraphNodes {
  constructor(
    // Inject provider-agnostic ports so LangGraph nodes stay decoupled from vendors.
    private readonly llm: LlmPort = llmProvider,
    private readonly vectorStore: VectorStorePort = vectorStoreProvider,
    // Inject the web search port so providers (Tavily, Brave, mocks) are swappable.
    private readonly webSearch: WebSearchPort = webSearchProvider,
    private readonly executionRepo: ResearchStepExecutionRepo = researchExecutionRepo,
  ) {}

  public plannerNode(state: ResearchStateType) {
    return plannerNode(state, this.llm);
  }

  public replanNode(state: ResearchStateType) {
    return replanNode(state, this.llm);
  }

  public routeByDocumentMode(state: ResearchStateType) {
    return routeByDocumentMode(state);
  }

  public prepareResearchStepNode(state: ResearchStateType) {
    return prepareResearchStepNode(state);
  }

  public executeConcurrentResearchStepsNode(state: ResearchStateType) {
    return executeConcurrentResearchStepsNode(
      state,
      this.llm,
      this.webSearch,
      this.executionRepo,
    );
  }

  public executeResearchStepNode(state: ResearchStateType) {
    return executeResearchStepNode(
      state,
      this.llm,
      this.webSearch,
      this.executionRepo,
    );
  }

  public routeAfterResearchStep(state: ResearchStateType) {
    return routeAfterResearchStep(state);
  }

  public ingestionNode(state: ResearchStateType) {
    return ingestionNode(state);
  }

  public retrievalNode(state: ResearchStateType) {
    return retrievalNode(state, this.vectorStore);
  }

  public generateAnswerNode(state: ResearchStateType) {
    return generateAnswerNode(state, this.llm);
  }
}

export const researchGraphNodes = new ResearchGraphNodes();

export {
  plannerNode,
  replanNode,
  ingestionNode,
  retrievalNode,
  executeConcurrentResearchStepsNode,
  executeResearchStepNode,
  prepareResearchStepNode,
  generateAnswerNode,
  routeByDocumentMode,
  routeAfterResearchStep,
};
