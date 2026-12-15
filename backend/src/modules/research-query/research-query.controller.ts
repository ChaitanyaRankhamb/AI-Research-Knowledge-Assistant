import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import {
  computeResearchRequestHash,
  researchQueryService,
} from "./research-query.service";
import { failureResponse, successResponse } from "../../utils/api-response";
import { parseApiError } from "../../utils/api-error-handler";
import { UserRequestSchema } from "../../validations/research-query.validation";

export interface ResearchQueryControllerDeps {
  queryService?: Pick<typeof researchQueryService, "processResearchQuery">;
  computeHash?: typeof computeResearchRequestHash;
}

export class ResearchQueryController {
  private readonly queryService: Pick<
    typeof researchQueryService,
    "processResearchQuery"
  >;
  private readonly computeHash: typeof computeResearchRequestHash;

  constructor(deps: ResearchQueryControllerDeps = {}) {
    this.queryService = deps.queryService ?? researchQueryService;
    this.computeHash = deps.computeHash ?? computeResearchRequestHash;
  }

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
    const parsedRequest = UserRequestSchema.safeParse(req.body);
    if (!parsedRequest.success) {
      return failureResponse(
        res,
        parsedRequest.error.issues[0]?.message ||
          "Invalid research query request.",
        400,
        parsedRequest.error.flatten(),
      );
    }

    const validatedData = parsedRequest.data;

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

    // Generate requestId and executionId in the backend.
    const requestId = validatedData.requestId ?? randomUUID();

    // Determine the execution ID based on the selected workflow action.
    const executionId =
      (action === "edit_plan" ? requestId : validatedData.executionId) ??
      (action === "approve_plan" ? undefined : requestId);

    // Read the client-supplied Idempotency-Key header and hash the canonical payload.
    const idempotencyKey = req.header("idempotency-key")?.trim() || undefined;
    const requestHash = this.computeHash({
      action,
      query: query?.trim(),
      pastedText: pastedText?.trim(),
      userPlanEdits: userPlanEditsValue,
      researchPlan: validatedData.researchPlan,
      conversationHistory: validatedData.conversationHistory,
      sessionId: validatedData.sessionId,
      executionId: validatedData.executionId,
      document: req.file,
    });

    // Send the validated request to the research query service.
    try {
      const result = await this.queryService.processResearchQuery(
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
          idempotencyKey, // passes idepotency key to service for idempotency handling
          requestHash, // passes request hash to service for idempotency handling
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
