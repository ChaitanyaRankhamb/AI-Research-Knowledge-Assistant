import { AUTH_API_BASE_URL, fetchapi } from "./fetchapi";

// Type guard to safely access properties of unknown objects.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Represents the possible outcomes of the session-name generation request.
export type ResearchSessionNameResult =
  | {
      success: true;
      status: "pending" | "processing" | "completed";
      generatedName?: string;
    }
  | { success: false; message: string };

// Requests background generation of a research session name.
export async function generateResearchSessionName(
  sessionId: string,
): Promise<ResearchSessionNameResult> {
  try {
    // Send the session ID to the backend with a 60-second request timeout.
    const response = await fetchapi(
      `${AUTH_API_BASE_URL}/api/research-session-name`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.timeout(60000),
      },
    );

    // Parse the backend response for job status and generated name.
    const payload: unknown = await response.json();

    // Handle HTTP errors and extract the backend error message.
    if (!response.ok) {
      const message =
        typeof payload === "object" &&
        payload !== null &&
        "message" in payload &&
        typeof payload.message === "string"
          ? payload.message
          : `Name generation failed (${response.status}).`;

      return { success: false, message };
    }

    // Validate the response structure before accessing its data.
    if (!isRecord(payload) || !isRecord(payload.data)) {
      return {
        success: false,
        message: "The server returned an invalid session-name job status.",
      };
    }

    // Accept only the supported background job statuses.
    const status = payload.data.status;
    if (
      status !== "pending" &&
      status !== "processing" &&
      status !== "completed"
    ) {
      return {
        success: false,
        message: "The server returned an invalid session-name job status.",
      };
    }

    // Return the validated job status and generated name, if available.
    return {
      success: true,
      status,
      generatedName:
        typeof payload.data.generatedName === "string"
          ? payload.data.generatedName.trim()
          : undefined,
    };
  } catch (error: unknown) {
    // Handle network failures, timeout errors, and unexpected exceptions.
    return {
      success: false,
      message:
        error instanceof Error
          ? error.message
          : "Unable to generate a research session name.",
    };
  }
}
