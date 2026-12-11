import * as React from "react";
import {
  deleteResearchSession,
  getResearchSession,
  listResearchSessions,
  renameResearchSession,
} from "@/components/api/research-sessions.api";
import { generateResearchSessionName } from "@/components/api/research-session-name.api";
import {
  getSidebarNamingStatus,
  type ResearchSessionSidebarItem,
} from "../research-session-mappers";

interface UseResearchSessionsOptions {
  isLogged: boolean;
  userId: string | undefined;
  activeChatId: string | undefined;
  activeChatIdRef: React.MutableRefObject<string | undefined>;
  onDeleteActiveSession: () => void;
  onMissingActiveSession: () => void;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useResearchSessions({
  isLogged,
  userId,
  activeChatId,
  activeChatIdRef,
  onDeleteActiveSession,
  onMissingActiveSession,
  setErrorMessage,
}: UseResearchSessionsOptions) {
  // Stores the sessions currently displayed in the sidebar.
  const [sidebarSessions, setSidebarSessions] = React.useState<
    ResearchSessionSidebarItem[]
  >([]);

  // Tracks which user's session history has finished loading.
  const [sessionsLoadedForUser, setSessionsLoadedForUser] = React.useState<
    string | null
  >(null);

  // Prevents multiple naming-generation polling loops for the same session.
  const namingPollsRef = React.useRef(new Set<string>());

  // Fetches the latest sessions and updates the sidebar.
  const refreshSessions = React.useCallback(async (signal?: AbortSignal) => {
    const result = await listResearchSessions({ limit: 50 }, signal);

    // Ignore results if the request was cancelled.
    if (signal?.aborted) return [];

    setSidebarSessions(
      result.sessions.map((session) => ({
        id: session.id,
        displayName: session.displayName,
        namingStatus: getSidebarNamingStatus(session.generatedNameStatus),
      })),
    );

    return result.sessions;
  }, []);

  // Loads the user's session history when authentication changes.
  React.useEffect(() => {
    if (!isLogged || !userId) return;

    const controller = new AbortController();

    listResearchSessions({ limit: 50 }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;

        const sessions = result.sessions;

        // Convert API session data into the sidebar's expected format.
        setSidebarSessions(
          sessions.map((session) => ({
            id: session.id,
            displayName: session.displayName,
            namingStatus: getSidebarNamingStatus(
              session.generatedNameStatus,
            ),
          })),
        );

        // Clear the selected session if it no longer exists on the server.
        const selectedChatId = activeChatIdRef.current;
        if (
          selectedChatId &&
          !sessions.some((session) => session.id === selectedChatId)
        ) {
          onMissingActiveSession();
        }

        setSessionsLoadedForUser(userId);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "Unable to load research history.",
          );
          setSessionsLoadedForUser(userId);
        }
      });

    // Cancel the request when the effect is cleaned up.
    return () => controller.abort();
  }, [
    activeChatIdRef,
    isLogged,
    onMissingActiveSession,
    setErrorMessage,
    userId,
  ]);

  // Indicates whether the current user's session history is still loading.
  const isLoadingSessions =
    isLogged && Boolean(userId) && sessionsLoadedForUser !== userId;

  // Starts session-name generation and polls until it completes or times out.
  const handleGenerateSessionName = React.useCallback(
    async (sessionId: string) => {
      // Avoid duplicate generation/polling for the same session.
      if (namingPollsRef.current.has(sessionId)) return;
      namingPollsRef.current.add(sessionId);

      try {
        // Show the naming state immediately in the sidebar.
        setSidebarSessions((prev) =>
          prev.map((session) =>
            session.id === sessionId
              ? { ...session, namingStatus: "naming" }
              : session,
          ),
        );

        const result = await generateResearchSessionName(sessionId);

        if (result.success) {
          try {
            if (result.status !== "completed") {
              const deadline = Date.now() + 2 * 60 * 1000;
              let completed = false;

              // Poll session details until naming completes, fails, or times out.
              while (Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 1500));

                const detail = await getResearchSession(sessionId);

                if (detail.session.generatedNameStatus === "completed") {
                  completed = true;
                  break;
                }

                if (detail.session.generatedNameStatus === "failed") {
                  throw new Error(
                    detail.session.generatedNameError ||
                      "Session name generation failed.",
                  );
                }
              }

              // Refresh the sidebar even if the polling deadline expires.
              if (!completed) {
                await refreshSessions();
                return;
              }
            }

            // Fetch the latest display name after successful generation.
            await refreshSessions();
          } catch (error: unknown) {
            setSidebarSessions((prev) =>
              prev.map((session) =>
                session.id === sessionId
                  ? { ...session, namingStatus: "failed" }
                  : session,
              ),
            );

            setErrorMessage(
              error instanceof Error
                ? error.message
                : "Session name generation failed.",
            );
          }
        } else {
          // Reflect API-level generation failures in the sidebar.
          setSidebarSessions((prev) =>
            prev.map((session) =>
              session.id === sessionId
                ? { ...session, namingStatus: "failed" }
                : session,
            ),
          );

          setErrorMessage(result.message);
        }
      } finally {
        // Allow another naming attempt after this operation finishes.
        namingPollsRef.current.delete(sessionId);
      }
    },
    [refreshSessions, setErrorMessage],
  );

  // Automatically starts name generation for sessions marked as "naming".
  React.useEffect(() => {
    if (!isLogged) return;

    for (const session of sidebarSessions) {
      if (session.namingStatus === "naming") {
        void handleGenerateSessionName(session.id);
      }
    }
  }, [handleGenerateSessionName, isLogged, sidebarSessions]);

  // Updates a session's title and synchronizes the sidebar.
  const handleRenameSession = async (
    sessionId: string,
    title: string,
  ): Promise<boolean> => {
    try {
      const updated = await renameResearchSession(sessionId, title);

      setSidebarSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? {
                id: updated.id,
                displayName: updated.displayName,
                namingStatus: getSidebarNamingStatus(
                  updated.generatedNameStatus,
                ),
              }
            : session,
        ),
      );

      return true;
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to rename this session.",
      );
      return false;
    }
  };

  // Deletes a session and clears the active conversation if necessary.
  const handleDeleteSession = async (sessionId: string): Promise<boolean> => {
    try {
      await deleteResearchSession(sessionId);

      setSidebarSessions((prev) =>
        prev.filter((session) => session.id !== sessionId),
      );

      if (activeChatId === sessionId) onDeleteActiveSession();

      return true;
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : "Unable to delete this session.",
      );
      return false;
    }
  };

  return {
    sidebarSessions,
    setSidebarSessions,
    isLoadingSessions,
    refreshSessions,
    handleGenerateSessionName,
    handleRenameSession,
    handleDeleteSession,
  };
}