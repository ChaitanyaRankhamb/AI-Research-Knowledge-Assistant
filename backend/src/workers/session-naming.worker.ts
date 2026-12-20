
import {
  NonRetryableJobError,
  type JobContext,
  type SessionNamingJobData,
} from "../queues";
import { researchSessionRepo } from "../database";
import type { IResearchSessionRepository } from "../entities/research-session/researchSessionRepo";
import {
  researchSessionNameService,
  type ResearchSessionNameService,
} from "../modules/research-session-name/research-session-name.service";
import {
  logExecutionSummary,
  measurePerformance,
} from "../utils/performance-monitor";

export interface SessionNamingWorkerDeps {
  sessions: Pick<
    IResearchSessionRepository,
    "isValidId" | "findById" | "setGeneratedNameStatus"
  >;
  namingService: Pick<ResearchSessionNameService, "generateNameForWorker">;
}

export async function processSessionNamingJob(
  job: JobContext<SessionNamingJobData>,
  deps: SessionNamingWorkerDeps = {
    sessions: researchSessionRepo,
    namingService: researchSessionNameService,
  },
): Promise<void> {
  // Extract session and user IDs from the queued job.
  const { sessionId, userId } = job.payload;
  const perfExecutionId = `session:${sessionId}`;
  let ownsSession = false;

  try {
    // Reject malformed queue payloads before querying the database.
    if (
      !sessionId?.trim() ||
      !userId?.trim() ||
      !deps.sessions.isValidId(sessionId)
    ) {
      throw new NonRetryableJobError("Session-naming job contains invalid IDs.");
    }

    // Fetch the research session associated with this job.
    const session = await deps.sessions.findById(sessionId);

    // Stop permanently if the session no longer exists.
    if (!session) {
      throw new NonRetryableJobError(
        `Research session "${sessionId}" was not found by the naming worker.`,
      );
    }

    // Do not allow a queue job to access another user's session.
    if (session.getUserId().toString() !== userId) {
      throw new NonRetryableJobError(
        `Session-naming job user does not own session "${sessionId}".`,
      );
    }
    ownsSession = true;

    // Skip processing if the session already has a generated name.
    if (session.getGeneratedName()) return;

    // Mark the name-generation process as started.
    await deps.sessions.setGeneratedNameStatus(sessionId, "processing");

    // Generate a meaningful research session name and measure worker execution time (excluding queue wait).
    await measurePerformance(
      "SessionNaming",
      perfExecutionId,
      () => deps.namingService.generateNameForWorker(userId, sessionId),
      job.queueWaitMs !== undefined ? { queueWaitMs: job.queueWaitMs } : undefined,
    );
  } catch (error: unknown) {
    // Extract the HTTP status code when available.
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;

    // Identify whether the error is temporary and can be retried.
    const retryable =
      !(error instanceof NonRetryableJobError) &&
      (statusCode === undefined ||
        statusCode === 408 ||
        statusCode === 409 ||
        statusCode === 429 ||
        statusCode >= 500);

    // Check whether the current attempt is the final allowed attempt.
    const terminal = !retryable || job.attemptNumber >= job.maxAttempts;

    // Mark the status as failed permanently or pending for another retry.
    if (ownsSession) {
      await deps.sessions.setGeneratedNameStatus(
        sessionId,
        terminal ? "failed" : "pending",
        error instanceof Error ? error.message : String(error),
      );
    }

    // Prevent the queue broker from retrying non-recoverable errors.
    if (!retryable) {
      if (error instanceof NonRetryableJobError) throw error;
      throw new NonRetryableJobError(
        error instanceof Error ? error.message : String(error),
      );
    }

    // Re-throw retryable errors so the queue broker can apply its retry strategy.
    throw error;
  } finally {
    if (ownsSession) {
      logExecutionSummary(perfExecutionId);
    }
  }
}

export const processSessionNaming = (
  job: JobContext<SessionNamingJobData>,
): Promise<void> => processSessionNamingJob(job);


