import { z } from "zod";
import type { Request, Response, NextFunction } from "express";
import {
  researchSessionNameService,
  type ResearchSessionNameService,
} from "./research-session-name.service";
import { failureResponse, successResponse } from "../../utils/api-response";

// Validate the session ID received from the frontend.
const requestSchema = z.object({
  sessionId: z.string().trim().min(1),
});

export type ResearchSessionNameServicePort = Pick<
  ResearchSessionNameService,
  "enqueueName"
>;

export interface ResearchSessionNameControllerDeps {
  sessionNameService?: ResearchSessionNameServicePort;
}

export class ResearchSessionNameController {
  private readonly sessionNameService: ResearchSessionNameServicePort;

  constructor(deps: ResearchSessionNameControllerDeps = {}) {
    this.sessionNameService =
      deps.sessionNameService ?? researchSessionNameService;
  }

  public async handleGenerateName(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    // Ensure the request belongs to an authenticated user.
    if (!req.userId) {
      failureResponse(res, "Unauthorized - User ID missing", 401);
      return;
    }

    // Validate the incoming request body before processing it.
    const parsedRequest = requestSchema.safeParse(req.body);
    if (!parsedRequest.success) {
      failureResponse(res, "A valid sessionId is required.", 400);
      return;
    }

    try {
      // Enqueue the session-name generation job for background processing.
      const result = await this.sessionNameService.enqueueName(
        req.userId,
        parsedRequest.data.sessionId,
      );

      // Return 200 if the name already exists, otherwise 202 for queued processing.
      successResponse(
        res,
        result.status === "completed"
          ? "Research session name is already available."
          : "Research session name queued.",
        result,
        result.status === "completed" ? 200 : 202,
      );
    } catch (error: unknown) {
      // Forward unexpected errors to the centralized Express error handler.
      next(error);
    }
  }
}

// Export a single controller instance for route registration.
export const researchSessionNameController =
  new ResearchSessionNameController();
