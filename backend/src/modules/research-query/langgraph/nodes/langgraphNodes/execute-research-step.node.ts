
import { randomUUID } from "node:crypto";
import {
  type ResearchPlanStep,
  type ResearchStateType,
  type SearchResultItem,
  updatePlanSteps,
} from "../../../research-state";
import type { LlmMessage, LlmPort } from "../../../llm/llm.port";
import type { WebSearchPort } from "../../../search/web-search.port";
import { logWorkflowError, WorkflowError } from "../../../../../utils/api-error-handler";
import type { IResearchExecutionRepository } from "../../../../../entities/research-execution/researchExecutionRepo";
import {
  restoreResearchPlanSteps,
  toResearchExecutionError,
} from "../../../../../entities/research-execution/researchExecution";
import { AppError } from "../../../../../Error/appError";
import { measurePerformance } from "../../../../../utils/performance-monitor";

/**
 * Collects findings from completed prerequisite tasks.
 * If no dependencies are defined, it uses all other completed tasks.
 */
function formatRelevantFindings(
  step: ResearchPlanStep,
  allSteps: ResearchPlanStep[],
): string {
  const targetIds =
    step.dependsOn && step.dependsOn.length > 0
      ? new Set(step.dependsOn)
      : new Set(allSteps.filter((s) => s.id !== step.id).map((s) => s.id));

  // Include only completed tasks that the current task depends on.
  return allSteps
    .filter((s) => s.status === "completed" && s.result && targetIds.has(s.id))
    .map(
      (s) =>
        `### ${s.title} (${s.id})\nTask Objective: ${s.description || "Not specified"}\nFindings:\n${s.result}`,
    )
    .join("\n\n");
}

const INTERNAL_STEP_MAX_OUTPUT_TOKENS = 2500;

/**
 * Executes one research task using web search, document context,
 * previous task findings, and the LLM.
 */
async function executeSingleTask(
  step: ResearchPlanStep,
  currentPlan: ResearchPlanStep[],
  state: ResearchStateType,
  llm: LlmPort,
  // Accept WebSearchPort so tasks stay decoupled from any specific search vendor.
  webSearch: WebSearchPort,
): Promise<{
  id: string;
  result: string;
  outputSnippet: string;
  searchResults: SearchResultItem[];
}> {
  console.log(
    `[LangGraph Node: executeConcurrentResearchStepsNode] Researching task "${step.title}" (${step.id}) [dependsOn: [${(step.dependsOn || []).join(", ")}]]...`,
  );

  // Skip web search for dependent/synthesis steps; only independent steps query Tavily.
  const hasDependencies = Boolean(step.dependsOn && step.dependsOn.length > 0);
  let webResults: SearchResultItem[] = [];
  if (!hasDependencies) {
    // Build a search query using the main research question and task title.
    const searchQuery = `${state.query || ""} ${step.title}`.trim();
    try {
      // Fetch relevant web sources via the injected search provider adapter.
      webResults = await webSearch.search(searchQuery, { maxResults: 3 });
    } catch (error: unknown) {
      const formatted = logWorkflowError(
        `executeTask:${step.id}:${webSearch.providerName}`,
        error,
        {
          stepId: step.id,
          stepTitle: step.title,
          searchQuery,
        },
      );
      throw new WorkflowError({
        ...formatted,
        service: webSearch.providerName,
        message: `${webSearch.providerName} search failed: ${formatted.message}`,
      });
    }
  }

  // Format search results so the LLM can use them as evidence.
  const webEvidence =
    webResults.length > 0
      ? `<web_evidence>\n${webResults
          .map(
            (r, i) =>
              `[Web Source #${i + 1}]: "${r.title}"\nURL: ${r.url}\nExcerpt:\n${r.content}`,
          )
          .join("\n\n")}\n</web_evidence>`
      : "";

  // Define the LLM's role and instructions for this research task.
  const systemMessage: LlmMessage = {
    role: "system",
    content: `You are a careful, rigorous research analyst working through a research plan.
Synthesize and analyze information directly in clear, informative markdown text.
CRITICAL CONSTRAINT: Do NOT attempt to invoke external tools, function calls, or syntax such as "call:..." or "web_search(...)". Live web search and evidence collection has already been performed for you and is provided below.
Complete only the specified task using the provided document context, web search evidence, and prerequisite findings.
For document-based claims, ground findings strictly in supplied document context.
For external or web-based claims, reference the web source title and URL from the provided web evidence.
Return concise, substantive findings that can be synthesized into the final answer. Do not write the final user-facing answer yet.`,
  };

  // Restore conversation history as provider-neutral LlmMessage objects.
  const historyMessages: LlmMessage[] = (state.conversationHistory || []).map(
    (turn) => ({
      role:
        turn.role === "assistant"
          ? "assistant"
          : turn.role === "system"
            ? "system"
            : "user",
      content: turn.content,
    }),
  );

  // Get findings from completed tasks that this task depends on.
  const relevantFindings = formatRelevantFindings(step, currentPlan);

  // Include the full document when using direct document mode.
  const directContext =
    state.documentMode === "direct" && state.document?.content
      ? `<document_context fileName="${state.document.fileName}">\n${state.document.content}\n</document_context>`
      : "";

  // Include retrieved chunks when using document ingestion mode.
  const retrievedEvidence =
    state.documentMode === "ingest"
      ? `<retrieved_evidence>\n${(state.retrievedChunks || []).join("\n\n") || "No relevant evidence was retrieved."}\n</retrieved_evidence>`
      : "";

  // Combine the research question, task details, and available evidence.
  const humanMessage: LlmMessage = {
    role: "user",
    content: `Research question:
${state.query || "Analyze the supplied document."}

Current task (${step.id}): ${step.title}
Task objective: ${step.description || step.title}

${relevantFindings ? `Prerequisite task findings:\n${relevantFindings}\n` : ""}
${directContext}
${retrievedEvidence}
${webEvidence}

Investigate and provide substantive findings for this task in markdown text. Do not output tool or function calls.`,
  };

  let result: string;
  try {
    // Generate research findings using the LLM.
    result = await llm.generateResponse(
      [systemMessage, ...historyMessages, humanMessage],
      { maxOutputTokens: INTERNAL_STEP_MAX_OUTPUT_TOKENS },
    );
  } catch (error: unknown) {
    const formatted = logWorkflowError(`executeTask:${step.id}`, error, {
      stepId: step.id,
      stepTitle: step.title,
      query: state.query,
      dependsOn: step.dependsOn,
    });
    throw new WorkflowError(formatted);
  }

  // Retry with a simpler prompt if the LLM returns empty content.
  if (!result || !result.trim()) {
    console.warn(
      `[LangGraph Node: executeConcurrentResearchStepsNode] Task "${step.title}" (${step.id}) returned empty output; executing direct fallback prompt...`,
    );
    try {
      result = await llm.generateResponse(
        [
          {
            role: "system",
            content:
              "You are an expert technical researcher. Provide thorough, detailed research findings directly in plain markdown text. Do not output any tool calls or function calls.",
          },
          {
            role: "user",
            content: `Provide substantive research findings for: ${step.title}.\nObjective: ${step.description || step.title}\nContext/Evidence:\n${webEvidence || "Analyze standard framework documentation and best practices."}`,
          },
        ],
        { maxOutputTokens: INTERNAL_STEP_MAX_OUTPUT_TOKENS },
      );
    } catch (fallbackError) {
      console.warn(
        `[LangGraph] Fallback prompt for "${step.title}" failed:`,
        fallbackError,
      );
    }
  }

  // Stop execution if both the main and fallback prompts return empty content.
  if (!result || !result.trim()) {
    throw new Error(
      `[LangGraph] Research task "${step.title}" returned an empty result.`,
    );
  }

  // Keep a short preview of the result for execution tracking.
  const outputSnippet =
    result.length > 400 ? `${result.slice(0, 397)}...` : result;

  console.log(
    `[LangGraph Node: executeConcurrentResearchStepsNode] Completed task "${step.title}" (${step.id}).`,
  );

  return {
    id: step.id,
    result,
    outputSnippet,
    searchResults: webResults,
  };
}

/**
 * Runs multiple tasks with a fixed number of concurrent workers.
 */
async function executeTasksWithConcurrency<T, R>(
  items: T[],
  concurrencyLimit: number,
  taskFn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  // Store each task result at its original index.
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let currentIndex = 0;

  // Each worker picks the next available task until all tasks are processed.
  async function worker(): Promise<void> {
    while (currentIndex < items.length) {
      const idx = currentIndex++;
      try {
        const val = await taskFn(items[idx]);
        results[idx] = { status: "fulfilled", value: val };
      } catch (err) {
        // Store failures instead of stopping the other workers.
        results[idx] = { status: "rejected", reason: err };
      }
    }
  }

  // Create workers without exceeding the configured concurrency limit.
  const poolSize = Math.max(1, Math.min(concurrencyLimit, items.length));
  const workers = Array.from({ length: poolSize }, () => worker());
  await Promise.all(workers);
  return results;
}

export type ResearchStepExecutionRepo = Pick<
  IResearchExecutionRepository,
  | "ensureSteps"
  | "getSteps"
  | "claimStep"
  | "heartbeatStep"
  | "completeStep"
  | "failStep"
>;

/**
 * Executes research tasks according to their dependencies.
 * Independent tasks run concurrently in separate execution waves.
 */
export async function executeConcurrentResearchStepsNode(
  state: ResearchStateType,
  llm: LlmPort,
  webSearch: WebSearchPort,
  executionRepo: ResearchStepExecutionRepo,
): Promise<Partial<ResearchStateType>> {
  return measurePerformance("Execute", state.executionId, async () => {
  const executionId = state.executionId;

  // Reuse the existing worker ID or generate one for this execution.
  const workerId = state.executionWorkerId ?? randomUUID();

  // Prepare the research plan and default missing statuses to pending.
  let workingPlan: ResearchPlanStep[] = (state.researchPlan || []).map((s) => ({
    ...s,
    status: s.status || "pending",
  }));

  // Start with search results already available in the graph state.
  const allSearchResults: SearchResultItem[] = [...(state.searchResults || [])];

  if (executionId) {
    // Ensure execution tracking has records for all research steps.
    await executionRepo.ensureSteps(executionId, workingPlan);

    // Restore previously saved step statuses and results after a retry.
    const storedSteps = await executionRepo.getSteps(executionId);
    workingPlan = restoreResearchPlanSteps(workingPlan, storedSteps);

    // Reuse search results from previously completed steps.
    allSearchResults.push(
      ...storedSteps
        .filter((step) => step.status === "completed")
        .flatMap((step) => step.searchResults ?? []),
    );
  }

  console.log(
    `[LangGraph Node: executeConcurrentResearchStepsNode] Starting DAG execution for ${workingPlan.length} research task(s)...`,
  );

  let waveIndex = 1;

  // Continue until every research step is completed.
  while (workingPlan.some((s) => s.status !== "completed")) {
    // Collect IDs of tasks that have already completed.
    const completedIds = new Set(
      workingPlan.filter((s) => s.status === "completed").map((s) => s.id),
    );

    // Find pending tasks whose dependencies are all completed.
    let readySteps = workingPlan.filter(
      (s) =>
        s.status === "pending" &&
        (s.dependsOn || []).every((depId) => completedIds.has(depId)),
    );

    // Handle cases where invalid or circular dependencies block execution.
    if (readySteps.length === 0) {
      const remainingPending = workingPlan.find((s) => s.status === "pending");
      if (!remainingPending) {
        break; // All steps done
      }
      console.warn(
        `[LangGraph Node: executeConcurrentResearchStepsNode] No strictly ready tasks found; resolving dependency stall on ${remainingPending.id}.`,
      );
      readySteps = [remainingPending];
    }

    console.log(
      `[LangGraph Wave ${waveIndex}] Executing ${readySteps.length} task(s) concurrently in parallel:`,
      readySteps.map((s) => s.id),
    );

    // Mark the selected tasks as in progress.
    workingPlan = updatePlanSteps(
      workingPlan,
      readySteps.map((s) => ({ id: s.id, status: "in_progress" as const })),
    );

    // Run all ready tasks in the current wave concurrently.
    const settledResults = await executeTasksWithConcurrency(
      readySteps,
      readySteps.length,
      async (step) => {
        if (!executionId) {
          // Execute directly when MongoDB execution tracking is not enabled.
          return executeSingleTask(step, workingPlan, state, llm, webSearch);
        }

        // Claim the step to prevent another worker from executing it simultaneously.
        const claimed = await executionRepo.claimStep(
          executionId,
          step.id,
          workerId,
        );

        if (!claimed) {
          // Reuse the stored result if another attempt already completed this step.
          const current = (await executionRepo.getSteps(executionId))
            .find((stored) => stored.stepId === step.id);

          if (current?.status === "completed" && current.result) {
            return {
              id: step.id,
              result: current.result,
              outputSnippet:
                current.outputSnippet ?? current.result.slice(0, 400),
              searchResults: current.searchResults ?? [],
            };
          }

          throw new AppError(
            `Research step "${step.id}" could not be claimed because another worker owns it.`,
            409,
          );
        }

        // Extend the step lease periodically while the task is running.
        const heartbeat = setInterval(() => {
          void executionRepo
            .heartbeatStep(executionId, step.id, workerId)
            .then((alive) => {
              if (!alive) {
                console.error(
                  `[ResearchExecution] Lease for step "${step.id}" is no longer owned by this worker.`,
                );
              }
            })
            .catch((error: unknown) => {
              console.error(
                `[ResearchExecution] Failed to heartbeat step "${step.id}":`,
                error,
              );
            });
        }, 30_000);

        try {
          // Execute the task after successfully claiming it.
          const result = await executeSingleTask(
            step,
            workingPlan,
            state,
            llm,
            webSearch,
          );

          // Persist the task result and search sources via the execution port.
          await executionRepo.completeStep(
            executionId,
            step.id,
            workerId,
            {
              result: result.result,
              outputSnippet: result.outputSnippet,
              searchResults: result.searchResults,
            },
          );
          return result;
        } catch (error: unknown) {
          // Save the failure details so the task can be retried later.
          await executionRepo.failStep(
            executionId,
            step.id,
            workerId,
            toResearchExecutionError(error),
          );
          throw error;
        } finally {
          // Stop the heartbeat when the task finishes or fails.
          clearInterval(heartbeat);
        }
      },
    );

    // Keep only successfully completed task results from this wave.
    const waveResults = settledResults.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );

    // Collect web sources returned by the completed tasks.
    for (const res of waveResults) {
      if (res.searchResults && res.searchResults.length > 0) {
        allSearchResults.push(...res.searchResults);
      }
    }

    // Update the plan with the results of successfully completed tasks.
    workingPlan = updatePlanSteps(
      workingPlan,
      waveResults.map((res) => ({
        id: res.id,
        status: "completed" as const,
        result: res.result,
        outputSnippet: res.outputSnippet,
      })),
    );

    // Stop the workflow if any task in the current wave failed.
    const failures = settledResults.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    if (failures.length > 0) {
      const firstError = failures[0].reason;
      logWorkflowError("executeConcurrentResearchStepsNode", firstError, {
        waveIndex,
        readyStepIds: readySteps.map((s) => s.id),
        failedStepCount: failures.length,
        totalSteps: workingPlan.length,
      });
      throw firstError;
    }

    // Move to the next dependency wave.
    waveIndex++;
  }

  // Remove duplicate search sources using their URL or title.
  const seenUrls = new Set<string>();
  const dedupedSearchResults: SearchResultItem[] = [];
  for (const item of allSearchResults) {
    const key = item.url || item.title;
    if (key && !seenUrls.has(key)) {
      seenUrls.add(key);
      dedupedSearchResults.push(item);
    }
  }

  console.log(
    `[LangGraph Node: executeConcurrentResearchStepsNode] All ${workingPlan.length} research tasks completed across ${waveIndex - 1} wave(s). Collected ${dedupedSearchResults.length} web search source(s).`,
  );

  // Return the updated plan and deduplicated search results to the graph.
  return {
    researchPlan: workingPlan,
    searchResults: dedupedSearchResults,
  };
  });
}

// Keep the previous export name available for existing imports.
export const executeResearchStepNode = executeConcurrentResearchStepsNode;
