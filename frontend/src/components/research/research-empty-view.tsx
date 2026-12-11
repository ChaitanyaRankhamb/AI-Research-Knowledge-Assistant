"use client";

import { ResearchEmptyState } from "./research-empty-state";
import {
  ResearchQueryBar,
  type AttachedDocument,
} from "./research-query-bar";
import { ResearchErrorBanner } from "./research-error-banner";

interface ResearchEmptyViewProps {
  queryText: string;
  onQueryChange: (value: string) => void;
  onSubmit: (query: string, docs: AttachedDocument[]) => void;
  attachedDocs: AttachedDocument[];
  onAddDocs: (docs: AttachedDocument[]) => void;
  onRemoveDoc: (id: string) => void;
  isLoading: boolean;
  errorMessage: string | null;
  failedExecutionId: string | null;
  onRetry: () => void;
  onDismissError: () => void;
}

export function ResearchEmptyView({
  queryText,
  onQueryChange,
  onSubmit,
  attachedDocs,
  onAddDocs,
  onRemoveDoc,
  isLoading,
  errorMessage,
  failedExecutionId,
  onRetry,
  onDismissError,
}: ResearchEmptyViewProps) {
  return (
    // Center the initial research interface within the available space.
    <main className="flex-1 overflow-y-auto flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-3xl flex flex-col items-center">
        {/* Display the introductory heading before a conversation starts. */}
        <ResearchEmptyState />

        {/* Show errors with an optional retry action. */}
        {errorMessage && (
          <ResearchErrorBanner
            message={errorMessage}
            failedExecutionId={failedExecutionId}
            isLoading={isLoading}
            variant="empty"
            onRetry={onRetry}
            onDismiss={onDismissError}
          />
        )}

        {/* Input area for submitting the first research query and documents. */}
        <ResearchQueryBar
          value={queryText}
          onChange={onQueryChange}
          onSubmit={onSubmit}
          attachedDocs={attachedDocs}
          onAddDocs={onAddDocs}
          onRemoveDoc={onRemoveDoc}
          isLoading={isLoading}
        />
      </div>
    </main>
  );
}