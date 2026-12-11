import * as React from "react";
import {
  createIdempotencyKey,
  executeResearchQuery,
  type ChatMessage,
  type ResearchPlanStep,
} from "@/components/api/research-query.api";
import type { AttachedDocument } from "../research-query-bar";
import { getExecutionIdFromFailure } from "../research-session-mappers";
import type { ResearchMessage } from "../panel-view/conversation-feed";

export interface PendingIdempotencyOperation {
  idempotencyKey: string;
  signature: string;
}

interface UseResearchConversationOptions {
  messages: ResearchMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ResearchMessage[]>>;
  activeChatId: string | undefined;
  setActiveChatId: React.Dispatch<React.SetStateAction<string | undefined>>;
  activeChatIdRef: React.MutableRefObject<string | undefined>;
  viewMode: "empty" | "conversation";
  setViewMode: React.Dispatch<React.SetStateAction<"empty" | "conversation">>;
  setQueryText: React.Dispatch<React.SetStateAction<string>>;
  idempotencyKeyRef: React.MutableRefObject<PendingIdempotencyOperation | null>;
  setAttachedDocs: React.Dispatch<React.SetStateAction<AttachedDocument[]>>;
  activeDocument: AttachedDocument | null;
  setActiveDocument: React.Dispatch<
    React.SetStateAction<AttachedDocument | null>
  >;
  lastUserQuery: string;
  setLastUserQuery: React.Dispatch<React.SetStateAction<string>>;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setFailedExecutionId: React.Dispatch<
    React.SetStateAction<string | null>
  >;
  waitForResearchExecution: (executionId: string) => Promise<void>;
  handleGenerateSessionName: (sessionId: string) => Promise<void>;
  setSidebarSessions: React.Dispatch<
    React.SetStateAction<
      {
        id: string;
        displayName: string;
        namingStatus?: "naming" | "ready" | "failed";
      }[]
    >
  >;
}

export function useResearchConversation({
  messages,
  setMessages,
  activeChatId,
  setActiveChatId,
  activeChatIdRef,
  viewMode,
  setViewMode,
  setQueryText,
  idempotencyKeyRef,
  setAttachedDocs,
  activeDocument,
  setActiveDocument,
  lastUserQuery,
  setLastUserQuery,
  setIsLoading,
  setErrorMessage,
  setFailedExecutionId,
  waitForResearchExecution,
  handleGenerateSessionName,
  setSidebarSessions,
}: UseResearchConversationOptions) {
  // Synchronous guard prevents duplicate submissions from rapid double-clicks
  // before React flushes disabled button state.
  const isSubmittingRef = React.useRef(false);
  const planActionKeysRef = React.useRef<Map<string, string>>(new Map());

  React.useEffect(() => {
    planActionKeysRef.current.clear();
  }, [activeChatId]);

  // Handles a new research query or a follow-up in the current session.
  const handleSubmit = async (
    query: string,
    docs: AttachedDocument[],
  ) => {
    // Ignore empty submissions or concurrent double-clicks.
    if (!query && docs.length === 0) return;
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    const isFirstQuery = !activeChatId;

    // Prefer the newly attached document over the previously selected one.
    const attachedFile = docs[0]?.file || activeDocument?.file || null;
    const fileSignature = attachedFile
      ? `${attachedFile.name}:${attachedFile.size}:${attachedFile.lastModified}`
      : "";
    const signature = JSON.stringify({
      sessionId: activeChatId ?? null,
      query: query.trim(),
      file: fileSignature,
    });

    // Reuse the existing Idempotency-Key for retries of the same logical operation;
    // generate a fresh one when the input or session changes.
    const idempotencyKey =
      idempotencyKeyRef.current?.signature === signature
        ? idempotencyKeyRef.current.idempotencyKey
        : createIdempotencyKey();
    idempotencyKeyRef.current = { idempotencyKey, signature };

    // Switch from the empty screen to the conversation view.
    if (viewMode === "empty") {
      setViewMode("conversation");
    }

    // Display the first attached document in the document preview.
    if (docs.length > 0 && docs[0]) {
      setActiveDocument(docs[0]);
    }

    setLastUserQuery(query);

    // Create and display the user's message once per logical operation.
    const userMsgId = `user-${idempotencyKey}`;
    const newUserMessage: ResearchMessage = {
      id: userMsgId,
      role: "user",
      content: query,
      attachedDocs: docs.length > 0 ? [...docs] : undefined,
      createdAt: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    setMessages((prev) =>
      prev.some((message) => message.id === userMsgId)
        ? prev
        : [...prev, newUserMessage],
    );
    setIsLoading(true);
    setErrorMessage(null);

    // Build conversation context for the backend.
    const conversationHistory: ChatMessage[] = [
      ...messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
      { role: "user", content: query },
    ];

    try {
      // Send the query with Idempotency-Key header; backend generates requestId & executionId.
      const response = await executeResearchQuery({
        idempotencyKey,
        query: query || undefined,
        sessionId: activeChatId,
        document: attachedFile,
        conversationHistory,
        action: "generate_plan",
      });

      if (response.success) {
        idempotencyKeyRef.current = null;

        const sessionId = response.data.sessionId;
        const executionId = response.data.executionId;

        // Both IDs are required to track the accepted background execution.
        if (!sessionId || !executionId) {
          throw new Error(
            "The server accepted the request without returning its session and execution IDs.",
          );
        }

        // Store the newly created session as the active conversation.
        activeChatIdRef.current = sessionId;
        setActiveChatId(sessionId);

        if (isFirstQuery) {
          // Add the session to the sidebar immediately using a fallback title.
          const fallbackName =
            query.trim() || docs[0]?.file?.name || "Research session";

          setSidebarSessions((prev) => [
            {
              id: sessionId,
              displayName: fallbackName.slice(0, 80),
              namingStatus: "naming",
            },
            ...prev.filter((session) => session.id !== sessionId),
          ]);

          // Generate a meaningful session title in the background.
          void handleGenerateSessionName(sessionId);
        }

        // Clear the input after the backend accepts the request.
        setQueryText("");
        setAttachedDocs([]);

        // Wait for the background research workflow to finish.
        await waitForResearchExecution(executionId);
      } else {
        setErrorMessage(response.message);

        // Expose the failed execution ID when the server reports an error.
        if (response.statusCode && response.statusCode >= 500) {
          setFailedExecutionId(
            getExecutionIdFromFailure(response.errors) ?? null,
          );
        }
      }
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : "An unexpected error occurred.",
      );
    } finally {
      // Reset the loading and submission guards regardless of outcome.
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  // Approves the user's selected research plan and starts execution.
  const handleApprovePlan = async (
    messageId: string,
    plan: ResearchPlanStep[],
  ) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    setIsLoading(true);
    setErrorMessage(null);

    const executionId = messages.find(
      (message) => message.id === messageId,
    )?.executionId;

    const actionKey = `approve:${activeChatId ?? ""}:${executionId ?? messageId}`;
    const idempotencyKey =
      planActionKeysRef.current.get(actionKey) ?? createIdempotencyKey();
    planActionKeysRef.current.set(actionKey, idempotencyKey);

    // Optimistically update the UI to show that the plan was approved.
    setMessages((prev) =>
      prev.map((message) =>
        message.id === messageId
          ? {
              ...message,
              planApprovalStatus: "approved",
              researchPlan: plan.map((step) => ({
                ...step,
                status: "in_progress",
              })),
            }
          : message,
      ),
    );

    // Send the existing conversation context with the approval request.
    const historyPayload: ChatMessage[] = messages.map((message) => ({
      role: message.role,
      content: message.content,
    }));

    try {
      // Notify the backend that the user approved the plan.
      const response = await executeResearchQuery({
        idempotencyKey,
        executionId: executionId ?? undefined,
        sessionId: activeChatId,
        document: null,
        conversationHistory: historyPayload,
        action: "approve_plan",
        researchPlan: plan,
      });

      if (response.success) {
        planActionKeysRef.current.delete(actionKey);

        // Prefer the execution ID returned by the backend.
        const acceptedExecutionId = response.data.executionId ?? executionId;

        if (!acceptedExecutionId) {
          throw new Error("The server did not return the approved execution ID.");
        }

        // Monitor the approved research workflow.
        await waitForResearchExecution(acceptedExecutionId);
      } else {
        setErrorMessage(response.message);

        // Preserve the execution ID so the user can retry if necessary.
        if (response.statusCode && response.statusCode >= 500 && executionId) {
          setFailedExecutionId(executionId);
        } else {
          // Restore approval controls if the request failed before starting execution.
          setMessages((prev) =>
            prev.map((message) =>
              message.id === messageId
                ? {
                    ...message,
                    planApprovalStatus: "awaiting_approval",
                    researchPlan: plan,
                  }
                : message,
            ),
          );
        }
      }
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to execute approved plan.",
      );
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  // Sends user feedback and plan modifications to generate a revised plan.
  const handleEditPlan = async (
    messageId: string,
    plan: ResearchPlanStep[],
    feedback: string,
  ) => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    setIsLoading(true);
    setErrorMessage(null);

    // Preserve the current conversation as context for plan revision.
    const historyPayload: ChatMessage[] = messages.map((message) => ({
      role: message.role,
      content: message.content,
    }));

    const attachedFile = activeDocument?.file || null;

    // Locate the plan message to identify the query that originally created it.
    const planMessageIndex = messages.findIndex(
      (message) => message.id === messageId,
    );

    const queryForPlan =
      messages
        .slice(0, planMessageIndex < 0 ? messages.length : planMessageIndex)
        .reverse()
        .find((message) => message.role === "user")?.content ||
      lastUserQuery;

    // Reuse the same Idempotency-Key across retries for identical plan feedback.
    const actionKey = `edit:${activeChatId ?? ""}:${messageId}:${feedback.trim()}`;
    const idempotencyKey =
      planActionKeysRef.current.get(actionKey) ?? createIdempotencyKey();
    planActionKeysRef.current.set(actionKey, idempotencyKey);

    try {
      // Submit the original query, user feedback, and modified plan.
      const response = await executeResearchQuery({
        idempotencyKey,
        query: queryForPlan || undefined,
        sessionId: activeChatId,
        document: attachedFile,
        conversationHistory: historyPayload,
        action: "edit_plan",
        userPlanEdits: feedback,
        researchPlan: plan,
      });

      if (response.success) {
        planActionKeysRef.current.delete(actionKey);

        // A revised plan must be associated with an execution.
        if (!response.data.executionId) {
          throw new Error("The server did not return the revised execution ID.");
        }

        // Wait for the revised research workflow to finish.
        await waitForResearchExecution(response.data.executionId);
      } else {
        setErrorMessage(response.message);

        // Recover the execution ID from server errors when possible.
        if (response.statusCode && response.statusCode >= 500) {
          setFailedExecutionId(
            getExecutionIdFromFailure(response.errors) ?? null,
          );
        }
      }
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Failed to update research plan.",
      );
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  return { handleSubmit, handleApprovePlan, handleEditPlan };
}
