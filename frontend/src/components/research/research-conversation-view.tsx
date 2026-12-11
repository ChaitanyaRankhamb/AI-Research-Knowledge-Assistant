"use client";

import type { ResearchPlanStep } from "@/components/api/research-query.api";
import {
  ConversationFeed,
  type ResearchMessage,
} from "./panel-view/conversation-feed";
import {
  ResearchQueryBar,
  type AttachedDocument,
} from "./research-query-bar";
import { ResearchErrorBanner } from "./research-error-banner";

interface ResearchConversationViewProps {
  messages: ResearchMessage[];
  isLoading: boolean;
  onApprovePlan: (messageId: string, plan: ResearchPlanStep[]) => void;
  onEditPlan: (
    messageId: string,
    plan: ResearchPlanStep[],
    feedback: string,
  ) => void;
  queryText: string;
  onQueryChange: (value: string) => void;
  onSubmit: (query: string, docs: AttachedDocument[]) => void;
  attachedDocs: AttachedDocument[];
  onAddDocs: (docs: AttachedDocument[]) => void;
  onRemoveDoc: (id: string) => void;
  errorMessage: string | null;
  failedExecutionId: string | null;
  onRetry: () => void;
  onDismissError: () => void;
}

export function ResearchConversationView({
  messages,
  isLoading,
  onApprovePlan,
  onEditPlan,
  queryText,
  onQueryChange,
  onSubmit,
  attachedDocs,
  onAddDocs,
  onRemoveDoc,
  errorMessage,
  failedExecutionId,
  onRetry,
  onDismissError,
}: ResearchConversationViewProps) {
  return (
    // Main conversation container with relative positioning for overlays.
    <div className="relative flex-1 min-h-0 overflow-hidden">
      {/* Display the error banner when an error occurs. */}
      {errorMessage && (
        <ResearchErrorBanner
          message={errorMessage}
          failedExecutionId={failedExecutionId}
          isLoading={isLoading}
          variant="conversation"
          onRetry={onRetry}
          onDismiss={onDismissError}
        />
      )}

      {/* Scrollable area containing the conversation messages. */}
      <div
        className={`absolute inset-0 overflow-y-auto ${
          errorMessage ? "pt-16" : ""
        }`}
      >
        <ConversationFeed
          messages={messages}
          isLoading={isLoading}
          onApprovePlan={onApprovePlan}
          onEditPlan={onEditPlan}
        />
      </div>

      {/* Keep the query bar fixed at the bottom of the conversation view. */}
      <div className="pointer-events-none absolute bottom-0 left-0 right-4 z-20 bg-background px-3 pb-3 pt-0">
        {/* Re-enable pointer events only for the query bar itself. */}
        <div className="pointer-events-auto mx-auto w-full max-w-3xl">
          <ResearchQueryBar
            value={queryText}
            onChange={onQueryChange}
            onSubmit={onSubmit}
            attachedDocs={attachedDocs}
            onAddDocs={onAddDocs}
            onRemoveDoc={onRemoveDoc}
            isLoading={isLoading}
            placeholder="Ask a follow-up research question in this conversation..."
          />
        </div>
      </div>
    </div>
  );
}