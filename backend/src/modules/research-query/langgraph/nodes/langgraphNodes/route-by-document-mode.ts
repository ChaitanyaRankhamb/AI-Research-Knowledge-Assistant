
import type { ResearchStateType } from "../../../research-state";

// Routes the workflow based on how the uploaded document should be handled.
export function routeByDocumentMode(
  state: ResearchStateType,
): "retrievalNode" | "prepareResearchStepNode" {
  console.log(
    `[LangGraph Router] Evaluating documentMode: "${state.documentMode}"`,
  );

  // Choose the next node according to the document mode.
  switch (state.documentMode) {
    case "ingest":
      // Retrieve relevant chunks from Qdrant for ingested documents.
      return "retrievalNode";
    case "direct": // calls prepareResearchStepNode, skips retrievalNode
    case "none": // calls prepareResearchStepNode, skips retrievalNode
    default:
      // Execute research tasks without the retrieval step.
      return "prepareResearchStepNode";
  }
}
