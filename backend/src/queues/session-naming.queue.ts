
import { Queue } from "bullmq";
import { queueConnection } from "../config/bullmq.connection";

// Define the name used to identify the session-naming queue.
export const SESSION_NAMING_QUEUE_NAME = "session-naming";

// Define the data required to generate a research session name.
export interface SessionNamingJobData {
  sessionId: string;
  userId: string;
}

// Maintain a single queue instance to avoid creating multiple queues.
let queue: Queue<SessionNamingJobData> | undefined;

export function getSessionNamingQueue(): Queue<SessionNamingJobData> {
  // Initialize the queue only when it is accessed for the first time.
  if (!queue) {
    queue = new Queue<SessionNamingJobData>(SESSION_NAMING_QUEUE_NAME, {
      // Configure the Redis connection used by BullMQ.
      connection : queueConnection,

      // Define default retry and job-cleanup policies.
      defaultJobOptions: {
        // Allow each job up to three processing attempts.
        attempts: 3,

        // Increase the delay between retries exponentially.
        backoff: { type: "exponential", delay: 2000 },

        // Remove completed jobs after 24 hours or when the count exceeds 1000.
        removeOnComplete: { age: 24 * 60 * 60, count: 1000 },

        // Retain failed jobs for up to seven days for debugging.
        removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
      },
    });
  }

  return queue;
}

export async function getSessionNamingJobState(
  sessionId: string,
): Promise<string | null> {
  const job = await getSessionNamingQueue().getJob(
    `session-name-${sessionId}`,
  );
  if (!job) return null;
  return await job.getState();
}

export async function enqueueSessionNaming(
  data: SessionNamingJobData,
): Promise<void> {
  // Get the existing session-naming queue instance.
  const queue = getSessionNamingQueue();

  // Generate a deterministic job ID to prevent duplicate naming jobs per session.
  const jobId = `session-name-${data.sessionId}`;

  // Check whether a job for this session already exists.
  const existing = await queue.getJob(jobId);

  if (existing) {
    const state = await existing.getState();

    // Retry the existing job if its previous execution failed.
    if (state === "failed") {
      await existing.retry("failed");
      return;
    }

    // Keep waiting/active/delayed jobs deduplicated.
    if (
      state === "active" ||
      state === "waiting" ||
      state === "delayed" ||
      state === "prioritized" ||
      state === "waiting-children"
    ) {
      return;
    }

    // Remove stale completed/unknown jobs so a stuck session can be re-queued cleanly.
    await existing.remove();
  }

  // Add a new session-naming job to the queue.
  await queue.add("generate-name", data, { jobId });
}

export async function removeSessionNamingJob(
  sessionId: string,
): Promise<boolean> {
  const job = await getSessionNamingQueue().getJob(
    `session-name-${sessionId}`,
  );
  if (!job) return true;

  // Active jobs cannot be removed; the worker rejects stale references without retrying.
  if ((await job.getState()) === "active") return false;

  await job.remove();
  return true;
}

export async function closeSessionNamingQueue(): Promise<void> {
  // Store the current queue instance before resetting the reference.
  const currentQueue = queue;

  // Reset the reference so a new queue can be initialized if needed.
  queue = undefined;

  // Close the queue gracefully and release its resources.
  if (currentQueue) {
    await currentQueue.close();
  }
}
