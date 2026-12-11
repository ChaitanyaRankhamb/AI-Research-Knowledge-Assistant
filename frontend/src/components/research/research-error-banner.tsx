"use client";

import { AlertCircle, X } from "lucide-react";

interface ResearchErrorBannerProps {
  message: string;
  failedExecutionId: string | null;
  isLoading: boolean;
  variant: "empty" | "conversation";
  onRetry: () => void;
  onDismiss: () => void;
}

export function ResearchErrorBanner({
  message,
  failedExecutionId,
  isLoading,
  variant,
  onRetry,
  onDismiss,
}: ResearchErrorBannerProps) {
  // Position the banner differently depending on the current view.
  const layoutClass =
    variant === "empty"
      ? "w-full mb-3"
      : "absolute left-4 right-4 top-2 z-10";

  return (
    <div
      className={`${layoutClass} flex items-center justify-between gap-2 rounded-xl border border-destructive/20 bg-destructive/10 px-3.5 py-2 text-xs text-destructive animate-in fade-in`}
    >
      {/* Display the error icon and message. */}
      <div className="flex items-center gap-2">
        <AlertCircle className="size-4 shrink-0" />
        <span>{message}</span>
      </div>

      {/* Show retry only when a failed execution is available. */}
      {failedExecutionId && (
        <button
          type="button"
          onClick={onRetry}
          disabled={isLoading}
          className="rounded-md border border-destructive/30 px-2 py-1 font-medium hover:bg-destructive/15 disabled:opacity-50"
        >
          Retry
        </button>
      )}

      {/* Allow users to dismiss the error banner. */}
      <button
        type="button"
        onClick={onDismiss}
        className="rounded-md p-1 text-destructive/80 transition-colors hover:bg-destructive/15 hover:text-destructive"
        aria-label="Dismiss error"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}