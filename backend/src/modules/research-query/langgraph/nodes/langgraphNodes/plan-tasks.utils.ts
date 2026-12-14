import type { ResearchPlanStep } from "../../../research-state";

export interface RawPlanTaskInput {
  id?: string;
  title: string;
  description?: string;
  dependsOn?: string[];
}

/**
 * Creates a predefined fallback research plan when LLM plan generation fails.
 */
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
 * Assigns sequential IDs and removes invalid, forward, or self-referential dependencies.
 */
export function sanitizePlanTasks(
  rawTasks: RawPlanTaskInput[],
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
    return sanitizePlanTasks(parsed as RawPlanTaskInput[]);
  } catch {
    return undefined;
  }
}
