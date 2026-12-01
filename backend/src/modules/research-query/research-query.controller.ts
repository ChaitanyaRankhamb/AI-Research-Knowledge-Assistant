import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { researchQueryService } from "./research-query.service";
import { failureResponse, successResponse } from "../../utils/api-response";
import { parseApiError } from "../../utils/api-error-handler";
import { z } from "zod";
import { UserRequestSchema } from "../../validations/research-query.validation";

class ResearchQueryController {
  public async handleResearchQuery(
    req: Request,
    res: Response,
  ): Promise<unknown> {
    // Extract the authenticated user's ID from the request.
    const userId = req.userId;

    // Reject requests from unauthenticated users.
    if (!userId) {
      return failureResponse(res, "Unauthorized - User ID missing", 401);
    }

    // Validate the incoming request body using the Zod schema.
    const validatedData = UserRequestSchema.parse(req.body);

    // Extract the main query, pasted content, and plan edits.
    const { query, pastedText, userPlanEdits } = validatedData;

    // Remove unnecessary whitespace from user-provided plan edits.
    const cleanUserEdits = userPlanEdits?.trim();

    // Determine the requested workflow action based on the provided input.
    const action =
      validatedData.action ??
      (validatedData.planApproved
        ? "approve_plan"
        : cleanUserEdits
          ? "edit_plan"
          : "generate_plan");

    // Include plan edits only when the user is editing an existing plan.
    const userPlanEditsValue =
      action === "edit_plan" ? cleanUserEdits : undefined;

    // Generate a unique request ID when the client doesn't provide one.
    const requestId = validatedData.requestId ?? randomUUID();

    // Determine the execution ID based on the selected workflow action.
    const executionId =
      (action === "edit_plan" ? requestId : validatedData.executionId) ??
      (action === "approve_plan" ? undefined : requestId);

    // Send the validated request to the research query service.
    try {
      const result = await researchQueryService.processResearchQuery(
        userId,
        query?.trim(),
        pastedText?.trim(),
        req.file,
        validatedData.conversationHistory,
        {
          // Pass workflow configuration and execution details to the service.
          action,
          userPlanEdits: userPlanEditsValue,
          researchPlan: validatedData.researchPlan,
          sessionId: validatedData.sessionId,
          executionId,
          requestId,
        },
      );

      // Return HTTP 202 to indicate that the request was accepted for processing.
      return successResponse(
        res,
        "Research query accepted for background processing.",
        result,
        202,
      );
    } catch (error: unknown) {
      // Normalize API errors into a consistent structure for logging and response.
      const parsed = parseApiError(error, "ResearchQueryController");

      // Log the error details to help debug failed research requests.
      console.error("\n" + "!".repeat(80));
      console.error(`[ResearchQueryController] FAILED RESEARCH QUERY:`);
      console.error(`Service: ${parsed.service}`);
      console.error(
        `   HTTP Status: ${parsed.statusCode} ${parsed.isRateLimit ? "(RATE LIMIT / QUOTA EXCEEDED)" : ""}`,
      );
      console.error(`Message: ${parsed.message}`);

      // Log additional error details when available.
      if (parsed.details) {
        console.error(
          `Details: `,
          JSON.stringify(parsed.details, null, 2),
        );
      }

      // Log the stack trace for debugging unexpected errors.
      if (error instanceof Error && error.stack) {
        console.error(`   Stack trace:`, error.stack);
      }

      console.error("!".repeat(80) + "\n");

      // Return a structured error response with execution and request identifiers.
      return failureResponse(res, parsed.message, parsed.statusCode, {
        service: parsed.service,
        node: parsed.node,
        isRateLimit: parsed.isRateLimit,
        statusCode: parsed.statusCode,
        details:
          parsed.details ||
          (error instanceof Error ? error.message : String(error)),
        executionId,
        requestId,
      });
    }
  }
}

// Export a single controller instance for route registration.
export const researchQueryController = new ResearchQueryController();
