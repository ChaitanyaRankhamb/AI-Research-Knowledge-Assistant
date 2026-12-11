
"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/src/components/ui/button";
import { ResearchSidebar } from "./research-sidebar";
import type { AttachedDocument } from "./research-query-bar";
import { useUser } from "@/context/UserContext";
import { getResearchExecution } from "@/components/api/research-executions.api";
import { getResearchSession } from "@/components/api/research-sessions.api";
import type { ResearchMessage } from "./panel-view/conversation-feed";
import { mapSessionHistory } from "./research-session-mappers";
import { useResearchSessions } from "./hooks/use-research-sessions";
import { useResearchExecution } from "./hooks/use-research-execution";
import {
  useResearchConversation,
  type PendingIdempotencyOperation,
} from "./hooks/use-research-conversation";
import { ResearchEmptyView } from "./research-empty-view";
import { ResearchConversationView } from "./research-conversation-view";

export function ResearchWorkspace() {
  // Get the current user's authentication state.
  const { user, isLogged, isLoading: isUserLoading } = useUser();

  // Manage workspace layout and current conversation state.
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [viewMode, setViewMode] = React.useState<"empty" | "conversation">(
    "empty",
  );

  // Manage query input and attached documents.
  const [queryText, setQueryText] = React.useState("");
  const [attachedDocs, setAttachedDocs] = React.useState<AttachedDocument[]>(
    [],
  );

  // Track the currently selected research session.
  const [activeChatId, setActiveChatId] = React.useState<string | undefined>();

  // Manage loading, errors, and conversation messages.
  const [isLoading, setIsLoading] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<ResearchMessage[]>([]);

  // Track the currently active document and last submitted query.
  const [activeDocument, setActiveDocument] =
    React.useState<AttachedDocument | null>(null);
  const [lastUserQuery, setLastUserQuery] = React.useState("");

  // Refs track the latest history request and active session without triggering re-renders.
  const historyRequestId = React.useRef(0);
  const activeChatIdRef = React.useRef<string | undefined>(undefined);
  const idempotencyKeyRef =
    React.useRef<PendingIdempotencyOperation | null>(null);

  const userId = user?.id;

  // Store the execution ID when a research workflow fails.
  const [failedExecutionId, setFailedExecutionId] = React.useState<
    string | null
  >(null);

  // Reset the workspace and clear all conversation-related state when starting a new chat.
  const handleNewChat = React.useCallback(() => {
    historyRequestId.current += 1;
    idempotencyKeyRef.current = null;
    activeChatIdRef.current = undefined;
    setViewMode("empty");
    setMessages([]);
    setAttachedDocs([]);
    setQueryText("");
    setErrorMessage(null);
    setFailedExecutionId(null);
    setActiveDocument(null);
    setActiveChatId(undefined);
    setLastUserQuery("");
  }, []);

  // Return to the empty workspace when the active session no longer exists.
  const handleMissingActiveSession = React.useCallback(() => {
    activeChatIdRef.current = undefined;
    setActiveChatId(undefined);
    setMessages([]);
    setViewMode("empty");
  }, []);

  // Custom hook for listing, renaming, deleting, and generating session names.
  const sessions = useResearchSessions({
    isLogged,
    userId,
    activeChatId,
    activeChatIdRef,
    onDeleteActiveSession: handleNewChat,
    onMissingActiveSession: handleMissingActiveSession,
    setErrorMessage,
  });

  // Custom hook for tracking execution progress and handling failed executions.
  const execution = useResearchExecution({
    activeChatIdRef,
    refreshSessions: sessions.refreshSessions,
    setMessages,
    setLastUserQuery,
    setErrorMessage,
    setIsLoading,
    failedExecutionId,
    setFailedExecutionId,
  });

  // Custom hook for submitting queries, editing plans, and managing conversations.
  const conversation = useResearchConversation({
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
    waitForResearchExecution: execution.waitForResearchExecution,
    handleGenerateSessionName: sessions.handleGenerateSessionName,
    setSidebarSessions: sessions.setSidebarSessions,
  });

  // Add newly selected documents to the existing attachment list.
  const handleAddDocs = (newDocs: AttachedDocument[]) => {
    setAttachedDocs((previous) => [...previous, ...newDocs]);
  };

  // Remove an attached document using its unique ID.
  const handleRemoveDoc = (id: string) => {
    setAttachedDocs((previous) => previous.filter((doc) => doc.id !== id));
  };

  // Load a selected session and restore its previous conversation.
  const handleSelectChat = async (sessionId: string) => {
    // Generate a request ID to prevent outdated responses from updating the workspace.
    const requestId = ++historyRequestId.current;
    idempotencyKeyRef.current = null;

    // Update the active session and reset the previous conversation state.
    activeChatIdRef.current = sessionId;
    setActiveChatId(sessionId);
    setViewMode("conversation");
    setMessages([]);
    setErrorMessage(null);
    setFailedExecutionId(null);
    setIsLoading(true);

    try {
      // Fetch the complete session history from the backend.
      const detail = await getResearchSession(sessionId);

      // Ignore the response if another session was selected in the meantime.
      if (requestId !== historyRequestId.current) return;

      // Convert backend session messages into the frontend message format.
      const loadedMessages = mapSessionHistory(detail);
      setMessages(loadedMessages);

      // Restore the most recent user query for the conversation.
      setLastUserQuery(
        [...loadedMessages]
          .reverse()
          .find((message) => message.role === "user")?.content ??
          detail.session.title,
      );

      // Clear document attachments when switching to an existing session.
      setActiveDocument(null);
      setAttachedDocs([]);

      // Find the latest execution associated with the loaded conversation.
      const latestExecutionId = [...loadedMessages]
        .reverse()
        .find((message) => message.executionId)?.executionId;

      if (latestExecutionId) {
        // Fetch the latest execution status to restore workflow progress.
        const progress = await getResearchExecution(latestExecutionId);

        // Ignore outdated execution responses.
        if (requestId !== historyRequestId.current) return;

        // Restore the failed execution state and display its error.
        if (progress.status === "failed") {
          setFailedExecutionId(latestExecutionId);
          setErrorMessage(
            progress.error?.message || "The research workflow failed.",
          );
        } else if (
          progress.status === "pending" ||
          progress.status === "processing"
        ) {
          // Resume polling when the execution is still running or waiting in the queue.
          void execution.waitForResearchExecution(latestExecutionId).catch(
            (error: unknown) => {
              // Display polling errors only if this session is still active.
              if (requestId === historyRequestId.current) {
                setErrorMessage(
                  error instanceof Error
                    ? error.message
                    : "Unable to load research progress.",
                );
              }
            },
          );
        }
      }
    } catch (error: unknown) {
      // Display session-loading errors only for the currently selected session.
      if (requestId === historyRequestId.current) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Unable to load this research session.",
        );
      }
    } finally {
      // Stop the loading indicator only for the latest session request.
      if (requestId === historyRequestId.current) setIsLoading(false);
    }
  };

  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-background text-foreground">
      {/* Sidebar provides session navigation and management. */}
      <ResearchSidebar
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
        activeChatId={activeChatId}
        sessions={isLogged ? sessions.sidebarSessions : []}
        sessionsLoading={sessions.isLoadingSessions}
        onSelectChat={(id) => void handleSelectChat(id)}
        onRenameSession={sessions.handleRenameSession}
        onDeleteSession={sessions.handleDeleteSession}
        onNewChat={handleNewChat}
      />

      <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {/* Display authentication options for users who are not logged in. */}
        <header className="absolute right-0 top-0 z-10 flex h-14 items-center gap-2 px-4">
          {!isUserLoading && !isLogged && (
            <>
              <Button
                render={<Link href="/login" />}
                nativeButton={false}
                variant="ghost"
                size="sm"
              >
                Log in
              </Button>
              <Button
                render={<Link href="/register" />}
                nativeButton={false}
                size="sm"
              >
                Sign up
              </Button>
            </>
          )}
        </header>

        {/* Render the empty workspace or active conversation based on the current state. */}
        {viewMode === "empty" || !isLogged || sessions.isLoadingSessions ? (
          <ResearchEmptyView
            queryText={queryText}
            onQueryChange={setQueryText}
            onSubmit={conversation.handleSubmit}
            attachedDocs={attachedDocs}
            onAddDocs={handleAddDocs}
            onRemoveDoc={handleRemoveDoc}
            isLoading={isLoading}
            errorMessage={errorMessage}
            failedExecutionId={failedExecutionId}
            onRetry={() => void execution.handleRetryResearch()}
            onDismissError={() => setErrorMessage(null)}
          />
        ) : (
          <ResearchConversationView
            messages={messages}
            isLoading={isLoading}
            onApprovePlan={conversation.handleApprovePlan}
            onEditPlan={conversation.handleEditPlan}
            queryText={queryText}
            onQueryChange={setQueryText}
            onSubmit={conversation.handleSubmit}
            attachedDocs={attachedDocs}
            onAddDocs={handleAddDocs}
            onRemoveDoc={handleRemoveDoc}
            errorMessage={errorMessage}
            failedExecutionId={failedExecutionId}
            onRetry={() => void execution.handleRetryResearch()}
            onDismissError={() => setErrorMessage(null)}
          />
        )}
      </div>
    </div>
  );
}
