
import type { Request, Response, NextFunction } from "express";
import { failureResponse, successResponse } from "../../utils/api-response";
import {
  researchExecutionService,
  type ResearchExecutionService,
} from "./research-execution.service";

export type ResearchExecutionServicePort = Pick<
  ResearchExecutionService,
  "getStatus" | "retry"
>;

export interface ResearchExecutionControllerDeps {
  executionService?: ResearchExecutionServicePort;
}

export class ResearchExecutionController {
  private readonly executionService: ResearchExecutionServicePort;

  constructor(deps: ResearchExecutionControllerDeps = {}) {
    this.executionService = deps.executionService ?? researchExecutionService;
  }

  public async getStatus(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {

    // Ensure the request is associated with an authenticated user.
    const userId = req.userId;
    if (!userId) {
      failureResponse(res, "Unauthorized - User ID missing", 401);
      return;
    }

    // Validate the execution ID received from the route parameters.
    const executionId = req.params.executionId;
    if (typeof executionId !== "string") {
      failureResponse(res, "Invalid research execution ID.", 400);
      return;
    }

    try {
      // Fetch the execution status while ensuring user ownership.
      const result = await this.executionService.getStatus(
        userId,
        executionId,
      );

      // Return the execution status to the client.
      successResponse(res, "Research execution status loaded.", result);
    } catch (error: unknown) {
      // Forward errors to the global error-handling middleware.
      next(error);
    }
  }

  public async retry(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {

    // Ensure only authenticated users can retry executions.
    if (!req.userId) {
      failureResponse(res, "Unauthorized - User ID missing", 401);
      return;
    }

    // Validate the execution ID received from the route parameters.
    const executionId = req.params.executionId;
    if (typeof executionId !== "string") {
      failureResponse(res, "Invalid research execution ID.", 400);
      return;
    }

    try {
      // Request the service to retry the failed research execution.
      const result = await this.executionService.retry(
        req.userId,
        executionId,
      );

      // Return 202 Accepted because the retry is queued for asynchronous processing.
      successResponse(res, "Research execution queued for retry.", result, 202);
    } catch (error: unknown) {
      // Forward errors to the global error-handling middleware.
      next(error);
    }
  }
}

// Export a single controller instance for route registration.
export const researchExecutionController =
  new ResearchExecutionController();
