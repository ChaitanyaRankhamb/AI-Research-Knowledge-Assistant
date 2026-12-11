
import {
  type ResearchStateType,
  updatePlanSteps,
} from "../../../research-state";

// Selects the next pending research task and marks it as in progress.
export function prepareResearchStepNode(
  state: ResearchStateType,
): Partial<ResearchStateType> {
  // Find the first research task that has not started yet.
  const nextStep = state.researchPlan.find(
    (step) => step.status === "pending",
  );

  // Stop execution if no pending task is available.
  if (!nextStep) {
    throw new Error(
      "[LangGraph] No pending research task is available to execute.",
    );
  }

  console.log(
    `[LangGraph Node: prepareResearchStepNode] Starting task "${nextStep.title}" (${nextStep.id}).`,
  );

  // Update the selected task's status in the research plan.
  return {
    researchPlan: updatePlanSteps(state.researchPlan, [
      { id: nextStep.id, status: "in_progress" },
    ]),
  };
}
