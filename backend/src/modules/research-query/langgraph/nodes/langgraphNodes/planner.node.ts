
import {
  type ResearchPlanStep,
  type ResearchStateType,
  GeneratedResearchPlanSchema,
  type GeneratedResearchPlan,
} from "../../../research-state";
import type { LlmMessage, LlmPort } from "../../../llm/llm.port";
import { createFallbackPlan, sanitizePlanTasks } from "./plan-tasks.utils.js";
import { logWorkflowError } from "../../../../../utils/api-error-handler";
import { measurePerformance } from "../../../../../utils/performance-monitor";

// Generates a dependency-aware research plan using the LLM.
export async function plannerNode(
  state: ResearchStateType,
  llm: LlmPort,
): Promise<Partial<ResearchStateType>> {
  return measurePerformance("Planner", state.executionId, async () => {
  console.log(
    `[LangGraph Node: plannerNode] Creating dependency-aware research tasks for "${state.query || "[Document Analysis]"}"...`,
  );

  // Define the LLM's role and instructions for creating the research plan.
  const systemMessage: LlmMessage = {
    role: "system",
    content: `You are an ace research planner. Decompose the research topic into 4 or 5 substantive research tasks.
Each task will be investigated by an AI analyst using uploaded document context, pasted text, and live web search before a final synthesis.
Independent tasks will be executed in parallel concurrently, while dependent tasks will wait for their prerequisite findings.
If the query involves both an uploaded document and general/external topics (e.g. official language/framework docs or best practices), assign tasks to inspect document specifics and search web documentation in parallel.

Make the tasks substantive, specific, and logically sequenced.
Do not include tasks about database setup, vector indexing, or generating the final answer.`,
  };

  // Provide the research question and document information to the LLM.
  const humanMessage: LlmMessage = {
    role: "user",
    content: `Research topic / question:
${state.query || "Analyze the supplied document."}

Document mode: ${state.documentMode}
Document: ${state.document?.fileName || "none"}

Create the dependency-aware research plan.`,
  };

  let structuredPlan: GeneratedResearchPlan | undefined;
  try {
    // Generate a structured plan using the predefined schema.
    structuredPlan = await llm.generateStructured(
      [systemMessage, humanMessage],
      GeneratedResearchPlanSchema,
    );
  } catch (error: unknown) {
    // Log the error and continue with the fallback plan if generation fails.
    const formatted = logWorkflowError("plannerNode", error, {
      query: state.query,
      documentMode: state.documentMode,
      document: state.document?.fileName,
    });
    console.warn(
      "[LangGraph Node: plannerNode] Structured generation failed, falling back to standard plan:",
      formatted.message,
    );
  }

  let researchPlan: ResearchPlanStep[];

  // Use the generated plan when it contains at least three tasks.
  if (structuredPlan?.tasks && structuredPlan.tasks.length >= 3) {
    researchPlan = sanitizePlanTasks(structuredPlan.tasks);
  } else {
    // Use the predefined plan when the generated plan is invalid.
    console.warn(
      "[LangGraph Node: plannerNode] The LLM returned an invalid research plan; using standard fallback.",
    );
    researchPlan = createFallbackPlan();
  }

  console.log(
    `[LangGraph Node: plannerNode] Initialized ${researchPlan.length} research task(s) with dependencies:`,
    researchPlan.map((s) => `${s.id} (dependsOn: [${s.dependsOn.join(", ")}]): ${s.title}`),
  );

  // Save the plan and wait for user approval before execution.
  return {
    researchPlan,
    planApprovalStatus: "awaiting_approval",
  };
  });
}
