
import type { ResearchStateType } from "../../../research-state";

// Decides whether to execute another research task or generate the final answer.
export function routeAfterResearchStep(
  state: ResearchStateType,
): "prepareResearchStepNode" | "generateAnswerNode" {
  // Continue research if any task is still pending; otherwise generate the answer.
  return state.researchPlan.some((step) => step.status === "pending")
    ? "prepareResearchStepNode"
    : "generateAnswerNode";
}
