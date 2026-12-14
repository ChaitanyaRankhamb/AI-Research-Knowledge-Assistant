import { Queue } from "bullmq";
import { queueConnection } from "../config/bullmq.connection";
import type {
  SessionNamingJobData,
  SessionNamingQueuePort,
} from "./job-queue.port";

// Unique BullMQ queue identifier.
export const SESSION_NAMING_QUEUE_NAME = "session-naming";

// States indicating that a job is still being processed or scheduled.
const IN_FLIGHT_JOB_STATES = new Set([
  "active",
  "waiting",
  "delayed",
  "prioritized",
  "waiting-children",
]);

// Exposes the minimum BullMQ job operations required by the adapter.
export interface BullMqJobHandle {
  getState(): Promise<string>;
  retry(state?: "completed" | "failed"): Promise<void>;
  remove(): Promise<void>;
}

// Defines the BullMQ queue operations used by this adapter.
export interface BullMqSessionNamingQueueLike {
  add(
    name: string,
    data: SessionNamingJobData,
    opts?: { jobId?: string },
  ): Promise<unknown>;
  getJob(jobId: string): Promise<BullMqJobHandle | undefined>;
  close(): Promise<void>;
}

/**
 * BullMQ implementation of SessionNamingQueuePort.
 * Encapsulates deterministic job IDs, BullMQ state transitions, and Redis connection handling.
 */
export class BullMqSessionNamingQueueAdapter
  implements SessionNamingQueuePort
{
  public readonly providerName = "BullMQ";
  private queue: BullMqSessionNamingQueueLike | undefined;
  private readonly injectedQueue: BullMqSessionNamingQueueLike | undefined;

  constructor(options: { queue?: BullMqSessionNamingQueueLike } = {}) {
    // Supports injecting mock or externally managed queues.
    this.injectedQueue = options.queue;
    this.queue = options.queue;
  }

  // Lazily initializes the Redis-backed BullMQ queue.
  private getQueue(): BullMqSessionNamingQueueLike {
    if (!this.queue) {
      this.queue = new Queue<SessionNamingJobData>(SESSION_NAMING_QUEUE_NAME, {
        connection: queueConnection,
        defaultJobOptions: {
          // Retry failed jobs up to three times with exponential backoff.
          attempts: 3,
          backoff: { type: "exponential", delay: 2000 },
          // Retain completed and failed jobs for debugging and monitoring.
          removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
          removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
        },
      }) as unknown as BullMqSessionNamingQueueLike;
    }

    return this.queue;
  }

  // Generates a deterministic job ID to prevent duplicate session-naming jobs.
  private buildJobId(sessionId: string): string {
    return `session-name-${sessionId}`;
  }

  public async isJobInFlight(sessionId: string): Promise<boolean> {
    // Retrieve the existing job associated with the session.
    const job = await this.getQueue().getJob(this.buildJobId(sessionId));
    if (!job) return false;

    // Check whether the job is currently active or scheduled.
    const state = await job.getState();
    return IN_FLIGHT_JOB_STATES.has(state);
  }

  public async enqueue(data: SessionNamingJobData): Promise<void> {
    const queue = this.getQueue();
    const jobId = this.buildJobId(data.sessionId);
    const existing = await queue.getJob(jobId);

    if (existing) {
      const state = await existing.getState();

      // Retry an existing failed job instead of creating a new one.
      if (state === "failed") {
        await existing.retry("failed");
        return;
      }

      // Skip enqueueing when the existing job is still in flight.
      if (IN_FLIGHT_JOB_STATES.has(state)) {
        return;
      }

      // Remove stale completed/unknown jobs so a stuck session can be re-queued cleanly.
      await existing.remove();
    }

    // Add a new session-naming job using its deterministic job ID.
    await queue.add("generate-name", data, { jobId });
  }

  public async removeJob(sessionId: string): Promise<boolean> {
    // Retrieve the job associated with the given session.
    const job = await this.getQueue().getJob(this.buildJobId(sessionId));
    if (!job) return true;

    // Active jobs cannot be removed; the worker rejects stale references without retrying.
    if ((await job.getState()) === "active") return false;

    // Remove the job when it is not actively processing.
    await job.remove();
    return true;
  }

  public async close(): Promise<void> {
    // Capture the current queue before resetting its reference.
    const currentQueue = this.queue;
    if (!this.injectedQueue) {
      this.queue = undefined;
    }

    // Close the queue only if it was initialized.
    if (currentQueue) {
      await currentQueue.close();
    }
  }
}

// Default application-wide session-naming queue adapter.
export const bullMqSessionNamingQueueAdapter =
  new BullMqSessionNamingQueueAdapter();