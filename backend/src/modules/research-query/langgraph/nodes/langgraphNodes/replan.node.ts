
import {
  type ResearchPlanStep,
  type ResearchStateType,
  GeneratedResearchPlanSchema,
  type GeneratedResearchPlan,
} from "../../../research-state";
import type { LlmMessage, LlmPort } from "../../../llm/llm.port";
import { sanitizePlanTasks } from "./plan-tasks.utils.js";
import { logWorkflowError } from "../../../../../utils/api-error-handler";
import { measurePerformance } from "../../../../../utils/performance-monitor";

// Rebuilds the research plan using the user's feedback and existing plan.
export async function replanNode(
  state: ResearchStateType,
  llm: LlmPort,
): Promise<Partial<ResearchStateType>> {
  return measurePerformance("Replanner", state.executionId, async () => {
  // Get the current plan and user's requested changes.
  const currentPlan = state.researchPlan || [];
  const userEdits = state.userPlanEdits?.trim() || "Please refine the plan.";

  console.log(
    `[LangGraph Node: replanNode] Remaking plan based on user feedback: "${userEdits}" (iteration ${state.planIterationCount || 1})...`,
  );

  // Convert the existing plan into text for the LLM prompt.
  const formattedExistingPlan = currentPlan
    .map(
      (s) =>
        `- ${s.id}: ${s.title} (Objective: ${s.description || "N/A"}, DependsOn: [${(s.dependsOn || []).join(", ")}])`,
    )
    .join("\n");

  // Define the rules the LLM must follow when revising the plan.
  const systemMessage: LlmMessage = {
    role: "system",
    content: `You are an expert research planner. The user has reviewed your research plan and provided feedback/edits.
Your task is to revise, remake, or adjust the research plan according to the user's requests while maintaining clear, logically ordered tasks and dependency relationships ("dependsOn").

Rules:
1. Incorporate the user's requested additions, removals, or focus changes faithfully.
2. Provide 3 to 6 task objects with id, title, description, and dependsOn.
3. Independent tasks should have dependsOn: [] so they can run concurrently in parallel.`,
  };

  // Provide the research topic, existing plan, and user feedback.
  const humanMessage: LlmMessage = {
    role: "user",
    content: `Research topic:
${state.query || "Analyze the supplied document."}

Current Research Plan:
${formattedExistingPlan || "No previous plan"}

User Feedback & Requested Edits:
"${userEdits}"

Generate the revised, dependency-aware research plan.`,
  };

  // Ask the LLM to generate a structured revised plan.
  let structuredPlan: GeneratedResearchPlan | undefined;
  try {
    structuredPlan = await llm.generateStructured(
      [systemMessage, humanMessage],
      GeneratedResearchPlanSchema,
    );
  } catch (error: unknown) {
    // Log the failure and continue with the existing plan as fallback.
    const formatted = logWorkflowError("replanNode", error, {
      query: state.query,
      userEdits,
      currentPlanLength: currentPlan.length,
      iterationCount: state.planIterationCount,
    });
    console.warn(
      "[LangGraph Node: replanNode] Structured replan failed, falling back to existing plan:",
      formatted.message,
    );
  }

  // Use the revised plan if valid; otherwise reset the existing tasks to pending.
  const finalPlan: ResearchPlanStep[] =
    structuredPlan?.tasks && structuredPlan.tasks.length >= 3
      ? sanitizePlanTasks(structuredPlan.tasks)
      : currentPlan.map((step) => ({
          ...step,
          status: "pending" as const,
          updatedAt: new Date().toISOString(),
        }));

  console.log(
    `[LangGraph Node: replanNode] Successfully remade ${finalPlan.length} research task(s):`,
    finalPlan.map((s) => `${s.id} (dependsOn: [${(s.dependsOn || []).join(", ")}]): ${s.title}`),
  );

  // Save the revised plan, request approval, clear edits, and increment the iteration.
  return {
    researchPlan: finalPlan,
    planApprovalStatus: "awaiting_approval",
    userPlanEdits: undefined, // Clear edits once processed
    planIterationCount: (state.planIterationCount || 1) + 1,
  };
  });
}
