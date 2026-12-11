import { API_BASE_URL, fetchapi } from "./fetchapi";

// Represents a research session in the sidebar or session list.
export interface ResearchSessionSummary {
  id: string;
  title: string;
  displayName: string;
  generatedNameStatus:
    | "not_requested"
    | "pending"
    | "processing"
    | "completed"
    | "failed";
  generatedNameError: string | null;
  status: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

// Represents an individual message stored in a research session.
export interface ResearchSessionMessage {
  id: string;
  sequence: number;
  role: "user" | "assistant" | "tool";
  content: string;
  executionId: string | null;
  planVersionId: string | null;
  sources: {
    sourceId: string;
    title: string;
    url?: string;
    snippet?: string;
    documentId?: string;
    chunkId?: string;
    retrievalScore?: number;
  }[];
  createdAt: string;
}

// Represents a versioned research plan associated with a session.
export interface ResearchSessionPlan {
  id: string;
  version: number;
  status: "draft" | "pending_approval" | "approved" | "superseded" | "rejected";
  createdAt: string;
  approvedAt: string | null;
  plan: {
    title: string;
    objective: string;
    steps: { id: string; title: string; description: string }[];
  };
}

// Represents the complete research session with its messages and plan history.
export interface ResearchSessionDetail {
  session: ResearchSessionSummary;
  messages: ResearchSessionMessage[];
  plans: ResearchSessionPlan[];
}

// Defines the paginated response returned by the session listing API.
interface SessionListResponse {
  sessions: ResearchSessionSummary[];
  total: number;
  page: number;
  limit: number;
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

  // Throw an error when the HTTP request or backend operation fails.
  if (!response.ok || !isRecord(payload) || payload.success !== true) {
    const message =
      isRecord(payload) && typeof payload.message === "string"
        ? payload.message
        : `Request failed (${response.status}).`;
    throw new Error(message);
  }

  // Ensure the backend response contains the expected data property.
  if (!("data" in payload)) {
    throw new Error("The server returned an invalid session response.");
  }

  // Return the response data using the expected generic type.
  return payload.data as T;
}

// Fetch the user's research sessions with pagination and optional search.
export function listResearchSessions(
  options: { page?: number; limit?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<SessionListResponse> {
  // Build query parameters dynamically based on the provided filters.
  const params = new URLSearchParams();

  if (options.page) params.set("page", String(options.page));
  if (options.limit) params.set("limit", String(options.limit));
  if (options.search?.trim()) params.set("search", options.search.trim());

  const queryString = params.toString();
  const query = queryString ? `?${queryString}` : "";

  // Send the GET request and support cancellation through AbortSignal.
  return requestData(`${API_BASE_URL}/api/research-sessions${query}`, {
    method: "GET",
    signal,
  });
}

// Fetch a specific research session with its messages and plan history.
export function getResearchSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ResearchSessionDetail> {
  // Encode the session ID to safely include it in the URL.
  return requestData(
    `${API_BASE_URL}/api/research-sessions/${encodeURIComponent(sessionId)}`,
    { method: "GET", signal },
  );
}

// Update the title of an existing research session.
export function renameResearchSession(
  sessionId: string,
  title: string,
): Promise<ResearchSessionSummary> {
  // Validate the session ID before making the API request.
  if (!sessionId) {
    throw new Error("Session ID is required to rename a research session.");
  }

  // Prevent empty or whitespace-only session titles.
  if (!title || !title.trim()) {
    throw new Error("A non-empty title is required to rename a research session.");
  }

  // Send the updated title using a PATCH request.
  return requestData(
    `${API_BASE_URL}/api/research-sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    },
  );
}

// Permanently delete a research session.
export function deleteResearchSession(sessionId: string): Promise<{ id: string }> {
  // Ensure a valid session ID is provided before deletion.
  if (!sessionId) {
    throw new Error("Session ID is required to delete a research session.");
  }

  // Send the DELETE request and return the deleted session ID.
  return requestData(
    `${API_BASE_URL}/api/research-sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}
