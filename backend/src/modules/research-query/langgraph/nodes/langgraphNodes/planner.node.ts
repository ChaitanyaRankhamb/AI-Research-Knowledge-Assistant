
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  type ResearchPlanStep,
  type ResearchStateType,
  GeneratedResearchPlanSchema,
  type GeneratedResearchPlan,
} from "../../../research-state";
import { llmService, type LlmService } from "../../../llm/llm.service";
import { logWorkflowError } from "../../../../../utils/api-error-handler";

// Creates a predefined research plan when LLM plan generation fails.
export function createFallbackPlan(): ResearchPlanStep[] {
  const tasks = [
    {
      id: "step-1",
      title: "Define the research scope and core concepts",
      description:
        "Identify the primary question, key technical concepts, and research boundaries.",
      dependsOn: [],
    },
    {
      id: "step-2",
      title: "Gather factual evidence and data",
      description:
        "Collect primary facts, experimental evidence, and reported results.",
      dependsOn: [],
    },
    {
      id: "step-3",
      title: "Analyze findings and perspectives",
      description:
        "Evaluate how the evidence relates to the question and compare significant perspectives.",
      dependsOn: ["step-1", "step-2"],
    },
    {
      id: "step-4",
      title: "Assess limitations and implications",
      description:
        "Identify uncertainty, knowledge gaps, caveats, and practical implications.",
      dependsOn: ["step-3"],
    },
  ];

  // Assign the same creation timestamp and pending status to every task.
  const now = new Date().toISOString();
  return tasks.map((task) => ({
    ...task,
    status: "pending" as const,
    updatedAt: now,
  }));
}

/**
 * Converts raw LLM tasks into valid ResearchPlanStep objects.
 * Also assigns IDs and removes invalid dependencies.
 */
export function sanitizePlanTasks(
  rawTasks: Array<{
    id?: string;
    title: string;
    description?: string;
    dependsOn?: string[];
  }>,
): ResearchPlanStep[] {
  const plan: ResearchPlanStep[] = [];
  const validIds = new Set<string>();
  const now = new Date().toISOString();

  // Process each task and assign a consistent ID based on its position.
  for (const [index, item] of rawTasks.entries()) {
    const assignedId = `step-${index + 1}`;
    validIds.add(assignedId);

    // Keep only dependencies that refer to previously defined tasks.
    const sanitizedDependsOn = (item.dependsOn || []).filter(
      (dep): dep is string =>
        typeof dep === "string" && validIds.has(dep) && dep !== assignedId,
    );

    // Create a normalized research task with its initial status.
    plan.push({
      id: assignedId,
      title: item.title.trim(),
      description: item.description?.trim() || item.title.trim(),
      dependsOn: sanitizedDependsOn,
      status: "pending",
      updatedAt: now,
    });
  }

  return plan;
}

/**
 * Parses a JSON string response into research plan tasks.
 * Kept for backward compatibility.
 */
export function parsePlan(rawResponse: string): ResearchPlanStep[] | undefined {
  // Remove Markdown code fences before parsing the JSON.
  const cleanedJson = rawResponse
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  try {
    const parsed: unknown = JSON.parse(cleanedJson);

    // Accept plans containing between 3 and 6 tasks.
    if (!Array.isArray(parsed) || parsed.length < 3 || parsed.length > 6) {
      return undefined;
    }

    // Sanitize the parsed tasks before returning the plan.
    return sanitizePlanTasks(parsed as Parameters<typeof sanitizePlanTasks>[0]);
  } catch {
    return undefined;
  }
}

// Generates a dependency-aware research plan using the LLM.
export async function plannerNode(
  state: ResearchStateType,
  llm: LlmService = llmService,
): Promise<Partial<ResearchStateType>> {
  console.log(
    `[LangGraph Node: plannerNode] Creating dependency-aware research tasks for "${state.query || "[Document Analysis]"}"...`,
  );

  // Define the LLM's role and instructions for creating the research plan.
  const systemMessage = new SystemMessage(
    `You are an ace research planner. Decompose the research topic into 4 or 5 substantive research tasks.
Each task will be investigated by an AI analyst using uploaded document context, pasted text, and live web search before a final synthesis.
Independent tasks will be executed in parallel concurrently, while dependent tasks will wait for their prerequisite findings.
If the query involves both an uploaded document and general/external topics (e.g. official language/framework docs or best practices), assign tasks to inspect document specifics and search web documentation in parallel.

Make the tasks substantive, specific, and logically sequenced.
Do not include tasks about database setup, vector indexing, or generating the final answer.`,
  );

  // Provide the research question and document information to the LLM.
  const humanMessage = new HumanMessage(
    `Research topic / question:
${state.query || "Analyze the supplied document."}

Document mode: ${state.documentMode}
Document: ${state.document?.fileName || "none"}

Create the dependency-aware research plan.`,
  );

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
}
