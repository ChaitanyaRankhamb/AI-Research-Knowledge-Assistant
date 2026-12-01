
import { Job, UnrecoverableError } from "bullmq";
import { Types } from "mongoose";
import { researchSessionRepository } from "../database/mongo/research-session/researchSessionModelRepo";
import { researchSessionNameService } from "../modules/research-session-name/research-session-name.service";
import type { SessionNamingJobData } from "../queues/session-naming.queue";

export async function processSessionNaming(
  job: Job<SessionNamingJobData>,
): Promise<void> {
  // Extract session and user IDs from the queued job.
  const { sessionId, userId } = job.data;
  let ownsSession = false;

  try {
    // Reject malformed queue payloads before querying MongoDB.
    if (!Types.ObjectId.isValid(sessionId) || !Types.ObjectId.isValid(userId)) {
      throw new UnrecoverableError("Session-naming job contains invalid IDs.");
    }

    // Fetch the research session associated with this job.
    const session = await researchSessionRepository.findById(sessionId);

    // Stop permanently if the session no longer exists.
    if (!session) {
      throw new UnrecoverableError(
        `Research session "${sessionId}" was not found by the naming worker.`,
      );
    }

    // Do not allow a queue job to access another user's session.
    if (session.getUserId().toString() !== userId) {
      throw new UnrecoverableError(
        `Session-naming job user does not own session "${sessionId}".`,
      );
    }
    ownsSession = true;

    // Skip processing if the session already has a generated name.
    if (session.getGeneratedName()) return;

    // Mark the name-generation process as started.
    await researchSessionRepository.setGeneratedNameStatus(
      sessionId,
      "processing",
    );

    // Generate a meaningful research session name using the naming service.
    await researchSessionNameService.generateNameForWorker(userId, sessionId);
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
      !(error instanceof UnrecoverableError) &&
      (statusCode === undefined ||
        statusCode === 408 ||
        statusCode === 409 ||
        statusCode === 429 ||
        statusCode >= 500);

    // Check whether the current attempt is the final allowed attempt.
    const attempts = job.opts.attempts ?? 1;
    const terminal = !retryable || job.attemptsMade + 1 >= attempts;

    // Mark the status as failed permanently or pending for another retry.
    if (ownsSession) {
      await researchSessionRepository.setGeneratedNameStatus(
        sessionId,
        terminal ? "failed" : "pending",
        error instanceof Error ? error.message : String(error),
      );
    }

    // Prevent BullMQ from retrying non-recoverable errors.
    if (!retryable) {
      if (error instanceof UnrecoverableError) throw error;
      throw new UnrecoverableError(
        error instanceof Error ? error.message : String(error),
      );
    }

    // Re-throw retryable errors so BullMQ can apply its retry strategy.
    throw error;
  }
}


