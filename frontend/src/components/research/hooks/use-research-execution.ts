import * as React from "react";
import {
  getResearchExecution,
  retryResearchExecution,
} from "@/components/api/research-executions.api";
import { getResearchSession } from "@/components/api/research-sessions.api";
import { mapSessionHistory } from "../research-session-mappers";
import type { ResearchMessage } from "../panel-view/conversation-feed";

interface UseResearchExecutionOptions {
  activeChatIdRef: React.RefObject<string | undefined>;
  refreshSessions: () => Promise<unknown>;
  setMessages: React.Dispatch<React.SetStateAction<ResearchMessage[]>>;
  setLastUserQuery: React.Dispatch<React.SetStateAction<string>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  failedExecutionId: string | null;
  setFailedExecutionId: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useResearchExecution({
  activeChatIdRef,
  refreshSessions,
  setMessages,
  setLastUserQuery,
  setErrorMessage,
  setIsLoading,
  failedExecutionId,
  setFailedExecutionId,
}: UseResearchExecutionOptions) {
  // Polls the backend until the research execution reaches a terminal state.
  const waitForResearchExecution = React.useCallback(
    async (executionId: string): Promise<void> => {
      // Stop polling after 15 minutes to avoid waiting indefinitely.
      const deadline = Date.now() + 15 * 60 * 1000;

      // Start with a 1-second polling interval.
      let delayMs = 1000;

      while (Date.now() < deadline) {
        // Fetch the latest execution and session status.
        const progress = await getResearchExecution(executionId);

        // Stop polling and expose the failed execution for retry.
        if (
          progress.status === "failed" ||
          progress.sessionStatus === "failed"
        ) {
          setFailedExecutionId(executionId);
          throw new Error(
            progress.error?.message || "The research workflow failed.",
          );
        }

        // Handle successful completion or a plan awaiting user approval.
        if (
          progress.status === "completed" ||
          progress.sessionStatus === "awaiting_plan_approval"
        ) {
          // Fetch the latest persisted conversation history.
          const detail = await getResearchSession(progress.sessionId);

          // Update the UI only if this session is still active.
          if (activeChatIdRef.current === progress.sessionId) {
            const history = mapSessionHistory(detail);
            setMessages(history);

            // Restore the most recent user query from conversation history.
            setLastUserQuery(
              [...history]
                .reverse()
                .find((message) => message.role === "user")?.content ?? "",
            );
          }

          // Synchronize sidebar information with the backend.
          await refreshSessions();

          // Clear any previously failed execution.
          setFailedExecutionId(null);
          return;
        }

        // Wait before polling again and gradually increase the interval.
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        delayMs = Math.min(5000, Math.round(delayMs * 1.4));
      }

      // Inform the user that execution may still be running.
      throw new Error(
        "Research is still running. You can reopen this session to check its progress.",
      );
    },
    [
      activeChatIdRef,
      refreshSessions,
      setFailedExecutionId,
      setLastUserQuery,
      setMessages,
    ],
  );

  // Retries a failed execution and monitors its progress.
  const handleRetryResearch = React.useCallback(async () => {
    if (!failedExecutionId) return;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      // Ask the backend to re-enqueue the failed execution.
      await retryResearchExecution(failedExecutionId);

      // Monitor the retried execution until it completes or fails.
      await waitForResearchExecution(failedExecutionId);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to retry research.",
      );
    } finally {
      // Restore the loading state regardless of the outcome.
      setIsLoading(false);
    }
  }, [
    failedExecutionId,
    setErrorMessage,
    setIsLoading,
    waitForResearchExecution,
  ]);

  return {
    failedExecutionId,
    setFailedExecutionId,
    waitForResearchExecution,
    handleRetryResearch,
  };
}