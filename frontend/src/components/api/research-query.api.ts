
/**
 * Research Query API Client
 * Connects frontend research workspace to backend route: POST /api/research-query
 */

import { AUTH_API_BASE_URL, fetchapi } from "./fetchapi";

// Type guard to safely access properties of unknown objects.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Generates a client-side UUID for the Idempotency-Key HTTP header.
export function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }

  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

// Represents a message exchanged in the research conversation.
export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

// Represents an individual step in the research plan.
export interface ResearchPlanStep {
  id: string;
  title: string;
  description?: string;
  dependsOn?: string[];
  status: "pending" | "in_progress" | "completed" | "failed";
  outputSnippet?: string;
  result?: string;
  updatedAt?: string;
}

// Represents a web search result returned during research.
export interface WebSearchResult {
  sourceId?: string;
  title: string;
  url: string;
  content: string;
  score?: number;
}

// Defines all supported inputs for executing a research query.
export interface ResearchQueryParams {
  query?: string;
  idempotencyKey?: string;
  executionId?: string;
  sessionId?: string;
  pastedText?: string;
  document?: File | null;
  conversationHistory?: ChatMessage[];
  action?: "generate_plan" | "edit_plan" | "approve_plan";
  userPlanEdits?: string;
  researchPlan?: ResearchPlanStep[];
}

// Defines the structured data returned by the research API.
export interface ResearchQueryData {
  accepted?: boolean;
  status?: "pending" | "processing" | "completed" | "failed";
  sessionId?: string;
  executionId?: string;
  requestId?: string;
  mode?: string;
  query?: string | null;
  answer?: string;
  planApprovalStatus?: "awaiting_approval" | "edit_requested" | "approved";
  planIterationCount?: number;
  conversationHistory?: ChatMessage[];
  researchPlan?: ResearchPlanStep[];
  searchResults?: WebSearchResult[];
  retrievedChunks?: string[];
  totalChunks?: number;
  retrievedChunksCount?: number;
  documentFile?: string;
  pastedTextId?: string;
  [key: string]: unknown;
}

/**
 * Standard backend success payload shape.
 */
export interface BackendSuccessPayload {
  success: true;
  message: string;
  data: ResearchQueryData;
}

/**
 * Standard backend failure payload shape.
 */
export interface BackendFailurePayload {
  success: false;
  message: string;
  errors?: unknown;
}

/**
 * Unified return type for frontend consumers.
 * Discriminant: `success: true` | `success: false`.
 */
export type ResearchQueryResult =
  | {
      success: true;
      message: string;
      data: ResearchQueryData;
      statusCode: number;
    }
  | {
      success: false;
      message: string;
      errors?: unknown;
      statusCode?: number;
    };

/**
 * Executes a research query against POST /api/research-query.
 * Supports JSON and multipart/form-data requests.
 * Returns a consistent success or failure response.
 */
export async function executeResearchQuery(
  params: ResearchQueryParams,
  signal?: AbortSignal
): Promise<ResearchQueryResult> {
  // Extract the request parameters and provide an empty conversation history by default.
  const {
    query,
    idempotencyKey,
    executionId,
    sessionId,
    pastedText,
    document,
    conversationHistory = [],
    action,
    userPlanEdits,
    researchPlan,
  } = params;

  // Remove unnecessary whitespace from user-provided text.
  const cleanQuery = query?.trim();
  const cleanPastedText = pastedText?.trim();
  const cleanUserEdits = userPlanEdits?.trim();
  const resolvedIdempotencyKey =
    idempotencyKey?.trim() || createIdempotencyKey();

  // Validate that at least one research input or plan is provided.
  if (
    !cleanQuery &&
    !document &&
    !cleanPastedText &&
    !researchPlan?.length &&
    action !== "approve_plan"
  ) {
    return {
      success: false,
      message: "Please provide a search query, a document, or pasted text.",
      statusCode: 400,
    };
  }

  // Construct the backend API endpoint.
  const endpoint = `${AUTH_API_BASE_URL}/api/research-query`;

  try {
    let response: Response;

    // Use multipart/form-data when a document needs to be uploaded.
    if (document instanceof File) {
      const formData = new FormData();

      // Append available request fields to the multipart payload.
      if (cleanQuery) formData.append("query", cleanQuery);
      if (executionId) formData.append("executionId", executionId);
      if (sessionId) formData.append("sessionId", sessionId);
      if (cleanPastedText) formData.append("pastedText", cleanPastedText);
      if (action) formData.append("action", action);
      if (cleanUserEdits) formData.append("userPlanEdits", cleanUserEdits);

      // Serialize the research plan before adding it to FormData.
      if (researchPlan && researchPlan.length > 0) {
        formData.append("researchPlan", JSON.stringify(researchPlan));
      }

      // Attach the uploaded document.
      formData.append("document", document);

      // Include conversation history when available.
      if (conversationHistory.length > 0) {
        formData.append(
          "conversationHistory",
          JSON.stringify(conversationHistory)
        );
      }

      // Send the multipart request with the Idempotency-Key header.
      response = await fetchapi(endpoint, {
        method: "POST",
        headers: {
          "Idempotency-Key": resolvedIdempotencyKey,
        },
        body: formData,
        signal,
      });
    } else {
      // Use JSON when the request contains only query or text-based inputs.
      const jsonBody: Record<string, unknown> = {};

      // Include only the fields provided by the frontend.
      if (cleanQuery) jsonBody.query = cleanQuery;
      if (executionId) jsonBody.executionId = executionId;
      if (sessionId) jsonBody.sessionId = sessionId;
      if (cleanPastedText) jsonBody.pastedText = cleanPastedText;
      if (action) jsonBody.action = action;
      if (cleanUserEdits) jsonBody.userPlanEdits = cleanUserEdits;

      // Attach the research plan and conversation history when available.
      if (researchPlan && researchPlan.length > 0) {
        jsonBody.researchPlan = researchPlan;
      }

      if (conversationHistory.length > 0) {
        jsonBody.conversationHistory = conversationHistory;
      }

      // Send the JSON request with the Idempotency-Key header.
      response = await fetchapi(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": resolvedIdempotencyKey,
        },
        body: JSON.stringify(jsonBody),
        signal,
      });
    }

    // Read the response based on its content type.
    const contentType = response.headers.get("content-type") || "";
    let responseData: unknown = null;

    if (contentType.includes("application/json")) {
      responseData = await response.json();
    } else {
      // Handle non-JSON responses and attempt to parse JSON if possible.
      const text = await response.text();

      try {
        responseData = JSON.parse(text);
      } catch {
        responseData = { message: text };
      }
    }

    // Safely access response properties after validating the payload.
    const responsePayload = isRecord(responseData) ? responseData : {};

    // Return the standardized success response.
    if (response.ok && responsePayload.success !== false) {
      return {
        success: true,
        message:
          (typeof responsePayload.message === "string" &&
            responsePayload.message) ||
          "Research query processed successfully.",
        data: (responsePayload.data || responseData) as ResearchQueryData,
        statusCode: response.status,
      };
    }

    // Extract the backend error message and return a standardized failure response.
    const errorMessage =
      (typeof responsePayload.message === "string" &&
        responsePayload.message) ||
      (typeof responsePayload.error === "string" && responsePayload.error) ||
      `Request failed with status ${response.status}`;

    return {
      success: false,
      message: errorMessage,
      errors: responsePayload.errors ?? responseData,
      statusCode: response.status,
    };
  } catch (error: unknown) {
    // Handle requests explicitly canceled through AbortController.
    if (error instanceof DOMException && error.name === "AbortError") {
      return {
        success: false,
        message: "Research query request was canceled.",
      };
    }

    // Handle network failures and other unexpected request errors.
    const networkErrorMessage =
      error instanceof Error
        ? error.message
        : "Network error: Unable to connect to the research server. Please ensure the backend is running on port 8000.";

    return {
      success: false,
      message: networkErrorMessage,
      errors: error,
    };
  }
}
