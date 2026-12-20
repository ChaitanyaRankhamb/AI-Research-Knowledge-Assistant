
import {
  type ResearchStateType,
  type ChatMessage,
} from "../../../research-state";
import type { LlmPort } from "../../../llm/llm.port";
import { buildPromptForState } from "../../../prompts/research-prompts";
import { logWorkflowError, WorkflowError } from "../../../../../utils/api-error-handler";
import { measurePerformance } from "../../../../../utils/performance-monitor";

// Generates the final research answer after all research tasks are completed.
export async function generateAnswerNode(
  state: ResearchStateType,
  llm: LlmPort,
): Promise<Partial<ResearchStateType>> {
  return measurePerformance("Answer Generation", state.executionId, async () => {

  // Check whether every research task has been completed successfully.
  const incompleteSteps = state.researchPlan.filter(
    (step) => step.status !== "completed" || !step.result,
  );
  if (incompleteSteps.length > 0) {
    throw new Error(
      `[LangGraph] Cannot generate the final answer before all research tasks complete: ${incompleteSteps.map((step) => step.id).join(", ")}.`,
    );
  }

  console.log(
    `[LangGraph Node: generateAnswerNode] Generating answer for mode: "${state.documentMode}"...`,
  );

  // Build the final prompt using the research state and collected findings.
  const promptMessages = buildPromptForState(state);
  let answer: string;
  try {
    // Generate the final answer using the LLM.
    answer = await llm.generateResponse(promptMessages);
  } catch (error: unknown) {
    // Log the error with useful research execution details.
    const formatted = logWorkflowError("generateAnswerNode", error, {
      query: state.query,
      documentMode: state.documentMode,
      completedStepsCount: state.researchPlan.length,
      searchResultsCount: state.searchResults?.length || 0,
      retrievedChunksCount: state.retrievedChunks?.length || 0,
    });
    throw new WorkflowError(formatted);
  }

  // Prepare the user's message for conversation history.
  const userTurnText =
    state.query?.trim() ||
    (state.document?.fileName
      ? `[Uploaded and analyzed document: ${state.document.fileName}]`
      : "[Analyzed uploaded context]");

  // Append the current user request and generated answer to chat history.
  const updatedHistory: ChatMessage[] = [
    ...(state.conversationHistory || []),
    { role: "user", content: userTurnText },
    { role: "assistant", content: answer },
  ];

  // Return the final answer and updated conversation history to LangGraph.
  return {
    finalAnswer: answer,
    conversationHistory: updatedHistory,
  };
  });
}
