
import { researchExecutionRepository } from "../../database/mongo/research-execution/researchExecutionModelRepo";
import { researchSessionRepo } from "../../database";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import { AppError } from "../../Error/appError";
import { enqueueResearchWorkflow } from "../../queues/research-workflow.queue";

export interface ResearchExecutionServiceDeps {
  sessions: Pick<IResearchSessionRepository, "findById" | "updateSession">;
}

export class ResearchExecutionService {
  private readonly sessions: Pick<
    IResearchSessionRepository,
    "findById" | "updateSession"
  >;

  constructor(deps: Partial<ResearchExecutionServiceDeps> = {}) {
    this.sessions = deps.sessions ?? researchSessionRepo;
  }
  public async getStatus(userId: string, executionId: string) {
    // Fetch the execution record using its unique execution ID.
    const execution =
      await researchExecutionRepository.findByExecutionId(executionId);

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
    const execution =
      await researchExecutionRepository.findByExecutionId(executionId);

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
        await enqueueResearchWorkflow({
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
    const retryCount =
      await researchExecutionRepository.prepareRetry(executionId);

    const phase = execution.input.phase;

    // Update the session status according to the execution phase.
    session.updateStatus(phase === "execute" ? "executing" : "planning");
    await this.sessions.updateSession(session);

    try {
      // Add the retry job to the BullMQ research workflow queue.
      await enqueueResearchWorkflow({ executionId, phase, retryCount });
    } catch (error: unknown) {
      // Mark the execution as failed again if queue submission fails.
      await researchExecutionRepository.setExecutionStatus(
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
