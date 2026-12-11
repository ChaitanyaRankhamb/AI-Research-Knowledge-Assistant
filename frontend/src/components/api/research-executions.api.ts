
import { API_BASE_URL, fetchapi } from "./fetchapi";

// Represents the complete execution progress returned by the backend.
export interface ResearchExecutionProgress {
  executionId: string;
  requestId: string;
  sessionId: string;
  status: "pending" | "processing" | "completed" | "failed" | "skipped";
  retryCount: number;
  phase: "plan" | "replan" | "execute";
  sessionStatus:
    | "planning"
    | "awaiting_plan_approval"
    | "executing"
    | "completed"
    | "failed"
    | "cancelled";
  planApprovalStatus: "awaiting_approval" | "edit_requested" | "approved";
  error: { message: string } | null;

  // Contains individual workflow events and their execution progress.
  events: {
    eventId: string;
    name: string;
    status: "pending" | "processing" | "completed" | "failed" | "skipped";
    attemptCount: number;

    // Tracks the status and retry attempts of individual research steps.
    steps: {
      stepId: string;
      title: string;
      status: "pending" | "processing" | "completed" | "failed" | "skipped";
      attemptCount: number;
      error: { message: string } | null;
    }[];
  }[];
}

// Type guard to safely access properties of unknown response objects.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Reusable helper to send API requests and extract validated response data.
async function requestData<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetchapi(url, options);
  const payload: unknown = await response.json();

  // Validate the HTTP response and expected backend response structure.
  if (
    !response.ok ||
    !isRecord(payload) ||
    payload.success !== true ||
    !("data" in payload)
  ) {
    // Extract the backend error message or use a fallback message.
    const message =
      isRecord(payload) && typeof payload.message === "string"
        ? payload.message
        : `Request failed (${response.status}).`;

    throw new Error(message);
  }

  // Return the response data using the expected generic type.
  return payload.data as T;
}

// Fetch the current status and progress of a research execution.
export function getResearchExecution(
  executionId: string,
  signal?: AbortSignal,
): Promise<ResearchExecutionProgress> {
  // Encode the execution ID and support request cancellation.
  return requestData(
    `${API_BASE_URL}/api/research-executions/${encodeURIComponent(executionId)}`,
    { method: "GET", signal },
  );
}

// Request a retry for a failed research execution.
export function retryResearchExecution(
  executionId: string,
): Promise<{ executionId: string; requestId: string; status: "pending" }> {
  // Send a POST request to enqueue the execution for retry.
  return requestData(
    `${API_BASE_URL}/api/research-executions/${encodeURIComponent(executionId)}/retry`,
    { method: "POST" },
  );
}
