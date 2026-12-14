
import { researchExecutionRepo, researchSessionRepo } from "../../database";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import { AppError } from "../../Error/appError";
import {
  researchWorkflowQueue,
  type ResearchWorkflowQueuePort,
} from "../../queues";

export interface ResearchExecutionServiceDeps {
  executions: Pick<
    IResearchExecutionRepository,
    "findByExecutionId" | "prepareRetry" | "setExecutionStatus"
  >;
  sessions: Pick<IResearchSessionRepository, "findById" | "updateSession">;
  workflowQueue: Pick<ResearchWorkflowQueuePort, "enqueue">;
}

export class ResearchExecutionService {
  private readonly executions: ResearchExecutionServiceDeps["executions"];
  private readonly sessions: ResearchExecutionServiceDeps["sessions"];
  private readonly workflowQueue: ResearchExecutionServiceDeps["workflowQueue"];

  constructor(deps: Partial<ResearchExecutionServiceDeps> = {}) {
    this.executions = deps.executions ?? researchExecutionRepo;
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.workflowQueue = deps.workflowQueue ?? researchWorkflowQueue;
  }
  public async getStatus(userId: string, executionId: string) {
    // Fetch the execution record using its unique execution ID.
    const execution = await this.executions.findByExecutionId(executionId);

    if (!execution) {
      throw new AppError("Research execution not found.", 404);
    }

    // Verify that the execution belongs to a session owned by the requesting user.
    const session = await this.sessions.findById(
      execution.sessionId.toString(),
    );

    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research execution not found.", 404);
    }

    // Return execution details, events, and individual step statuses.
    return {
      executionId: execution.executionId,
      requestId: execution.requestId,
      sessionId: session.getId().toString(),
      status: execution.status,
      retryCount: execution.retryCount,
      phase: execution.input.phase,
      sessionStatus: session.getStatus(),
      planApprovalStatus: execution.input.planApprovalStatus,
      error: execution.error ?? null,

      // Include event-level execution progress and error information.
      events: execution.events.map((event) => ({
        eventId: event.eventId,
        name: event.name,
        status: event.status,
        attemptCount: event.attemptCount,
        startedAt: event.startedAt ?? null,
        completedAt: event.completedAt ?? null,
        error: event.error ?? null,

        // Include the status and execution details of individual steps.
        steps: event.steps.map((step) => ({
          stepId: step.stepId,
          title: step.title,
          status: step.status,
          attemptCount: step.attemptCount,
          startedAt: step.startedAt ?? null,
          completedAt: step.completedAt ?? null,
          error: step.error ?? null,
        })),
      })),
    };
  }

  public async retry(userId: string, executionId: string) {
    // Fetch the execution that the user wants to retry.
    const execution = await this.executions.findByExecutionId(executionId);

    if (!execution) {
      throw new AppError("Research execution not found.", 404);
    }

    // Verify session ownership before allowing the retry operation.
    const session = await this.sessions.findById(
      execution.sessionId.toString(),
    );

    if (!session || session.getUserId().toString() !== userId) {
      throw new AppError("Research execution not found.", 404);
    }

    // If already pending, avoid creating another retry and ensure the job is queued when appropriate.
    if (execution.status === "pending") {
      if (
        execution.input.phase === "execute" ||
        session.getStatus() !== "awaiting_plan_approval"
      ) {
        await this.workflowQueue.enqueue({
          executionId,
          phase: execution.input.phase,
          retryCount: execution.retryCount ?? 0,
        });
      }

      return {
        executionId,
        requestId: execution.requestId,
        status: "pending" as const,
      };
    }

    // Only failed executions are eligible for a new retry.
    if (execution.status !== "failed") {
      throw new AppError(
        `Research execution cannot be retried from status "${execution.status}".`,
        409,
      );
    }

    // Reset the failed execution and increment its retry count.
    const retryCount = await this.executions.prepareRetry(executionId);

    const phase = execution.input.phase;

    // Update the session status according to the execution phase.
    session.updateStatus(phase === "execute" ? "executing" : "planning");
    await this.sessions.updateSession(session);

    try {
      // Add the retry job to the workflow queue port.
      await this.workflowQueue.enqueue({ executionId, phase, retryCount });
    } catch (error: unknown) {
      // Mark the execution as failed again if queue submission fails.
      await this.executions.setExecutionStatus(
        executionId,
        "failed",
        {
          message:
            error instanceof Error
              ? `Research retry could not be queued: ${error.message}`
              : "Research retry could not be queued.",
          name: error instanceof Error ? error.name : undefined,
          occurredAt: new Date(),
        },
      );

      // Propagate the error to the global error handler.
      throw error;
    }

    // Return immediately because the actual retry runs asynchronously in a worker.
    return {
      executionId,
      requestId: execution.requestId,
      status: "pending" as const,
    };
  }
}

// Export a single service instance for use by the controller.
export const researchExecutionService = new ResearchExecutionService();
